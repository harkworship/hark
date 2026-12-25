//! Where the sentences in a fragment start and end.

use super::automaton::BookMatch;
use super::parser::Token;

/// Find the ASCII `needle` in `haystack` at a word boundary, ignoring ASCII
/// case. A boundary is the start or end of the string or a non-alphanumeric
/// byte. This keeps "turn to" from matching inside "return to".
///
/// Returns the byte offset of the first match. The needle is ASCII, so the
/// offset and offset + `needle.len()` are always char boundaries and safe to
/// slice with. Offsets from a `to_lowercase()` copy are not, because some
/// chars change byte length when lowercased, like 'ẞ' to 'ß'.
///
/// The songs module uses this too, to find hymn words and singing cues.
pub(crate) fn find_ascii_ci_word(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    let mut from = 0;
    while let Some(rel) = h[from..]
        .windows(n.len())
        .position(|w| w.eq_ignore_ascii_case(n))
    {
        let pos = from + rel;
        let end = pos + n.len();
        let pre_ok = pos == 0 || !h[pos - 1].is_ascii_alphanumeric();
        let post_ok = end >= h.len() || !h[end].is_ascii_alphanumeric();
        if pre_ok && post_ok {
            return Some(pos);
        }
        from = pos + 1;
    }
    None
}

/// "Numbers" or a bare "Song" capitalised at the start of a sentence.
pub(crate) fn sentence_capital(book: i32, mention: &str, before: &str) -> bool {
    let named = match book {
        22 => mention.eq_ignore_ascii_case("song") || mention.eq_ignore_ascii_case("songs"),
        4 => mention.eq_ignore_ascii_case("numbers"),
        _ => false,
    };
    named
        && mention.starts_with(char::is_uppercase)
        && before
            .trim_end()
            .chars()
            .next_back()
            .is_none_or(|ch| matches!(ch, '.' | '?' | '!' | ':'))
}

/// Whether `ch` at byte `at` ends a sentence. A full stop before a letter or digit ("10.30")
/// or after a title ("Dr.", "Prof.") ends nothing. A list, since "praise God." does end one.
fn ends_sentence(text: &str, at: usize, ch: char) -> bool {
    const TITLES: [&str; 18] = [
        "dr", "mr", "mrs", "ms", "rev", "st", "ps", "prof", "bro", "sis", "sr", "jr", "pst", "hon",
        "apst", "evang", "fr", "dcn",
    ];
    match ch {
        '!' | '?' => true,
        '.' => {
            let word = text[..at]
                .rsplit(|c: char| !c.is_alphabetic())
                .next()
                .unwrap_or_default();
            let title = TITLES.iter().any(|title| word.eq_ignore_ascii_case(title));
            !title && !text[at + 1..].starts_with(char::is_alphanumeric)
        }
        _ => false,
    }
}

/// The text after the last sentence end.
pub(crate) fn last_sentence(text: &str) -> &str {
    let end = text
        .char_indices()
        .rev()
        .find(|&(at, ch)| ends_sentence(text, at, ch));
    end.map_or(text, |(at, _)| &text[at + 1..])
}

/// The text up to the first sentence end.
pub(crate) fn first_sentence(text: &str) -> &str {
    let end = text
        .char_indices()
        .find(|&(at, ch)| ends_sentence(text, at, ch));
    end.map_or(text, |(at, _)| &text[..at])
}

pub(crate) fn prefix_before<'text, 'tokens>(
    tokens: &'tokens [Token<'text>],
    first: Option<&BookMatch>,
) -> &'tokens [Token<'text>] {
    &tokens[..first.map_or(tokens.len(), |book| {
        tokens.partition_point(|token| token.end <= book.start)
    })]
}

/// Whether `text` holds only spaces and punctuation.
pub(crate) fn wordless(text: &str) -> bool {
    text.chars()
        .all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation())
}

pub(crate) fn token_span<'text, 'tokens>(
    tokens: &'tokens [Token<'text>],
    start: usize,
    end: usize,
) -> &'tokens [Token<'text>] {
    &tokens[tokens.partition_point(|token| token.start < start)
        ..tokens.partition_point(|token| token.start < end)]
}

/// Whether `prefix` ends on one of `phrases`, as whole words, ignoring case.
pub(crate) fn ends_on_phrase(prefix: &str, phrases: &[&str]) -> bool {
    let prefix = prefix.trim_end_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | ':' | '"' | '“' | '‘')
    });
    phrases.iter().any(|cue| {
        let Some(start) = prefix.len().checked_sub(cue.len()) else {
            return false;
        };
        prefix
            .get(start..)
            .is_some_and(|tail| tail.eq_ignore_ascii_case(cue))
            && !prefix[..start]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
    })
}

pub(crate) fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}
