//! Small readers of plain text the other files share.

use crate::direct::automaton::BookMatcher;
use crate::direct::parser::{among as is_any, parse_spoken_number, ADDRESS_WORDS};

pub(super) const SNIPPET_MAX_CHARS: usize = 80;

/// Words Whisper writes for a pause. A fragment of only these keeps a hold.
pub(super) const FILLER: &[&str] = &["um", "uh", "er", "ah", "erm", "hmm", "eh", "ehm"];

pub(super) fn word_char(ch: char) -> bool {
    ch.is_alphanumeric() || matches!(ch, '\'' | '’')
}

/// A word said to the room. "O" is left out, since it opens a line of lyrics.
pub(super) fn addresses(word: &str) -> bool {
    !word.eq_ignore_ascii_case("o") && is_any(word, ADDRESS_WORDS)
}

pub(super) fn last_words(before: &str, count: usize) -> impl Iterator<Item = &str> {
    before
        .split_whitespace()
        .rev()
        .take(count)
        .map(|word| word.trim_matches(|ch: char| !ch.is_ascii_alphanumeric()))
}

/// The words of `before` after its last full stop or question mark.
pub(super) fn sentence_tail_keep_comma(before: &str) -> &str {
    before
        .rfind(['.', '?', '!'])
        .map_or(before, |at| &before[at + 1..])
}

/// The words of `before` after its last full stop, question mark or comma.
pub(super) fn sentence_tail(before: &str) -> &str {
    before
        .rfind(['.', '?', '!', ','])
        .map_or(before, |at| &before[at + 1..])
}

/// What follows the Bible book `text` starts with, as in "2 Corinthians".
fn after_opening_book(text: &str) -> Option<&str> {
    // The longest name, "Acts of the Apostles", fits well inside this.
    let mut end = text.len().min(40);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let found = BookMatcher::shared()
        .find_books(&text[..end])
        .into_iter()
        .next()?;
    (found.start == 0).then(|| &text[found.end.min(end)..])
}

/// Whether `text` starts with a Bible book, as in "2 Corinthians".
pub(super) fn names_a_book(text: &str) -> bool {
    after_opening_book(text).is_some()
}

/// Whether `text` sends people to a Bible book, as in "Turn to Isaiah" or "we're in
/// Proverbs". "Dare to Be a Daniel" names a book with no such word before it.
pub(super) fn points_to_a_book(text: &str) -> bool {
    BookMatcher::shared()
        .find_books(text)
        .into_iter()
        .any(|found| {
            let before = text[..found.start]
                .split_whitespace()
                .next_back()
                .unwrap_or("");
            is_any(before, &["to", "in", "into", "from", "open", "turn"])
        })
}

/// Whether `text` opens with a Bible reference, as in "John 3 16". A book
/// name with no chapter after it ("Mark my words") is not one.
pub(super) fn opens_with_reference(text: &str) -> bool {
    let after = after_opening_book(text.trim_start());
    after
        .and_then(|after| after.split_whitespace().next())
        .is_some_and(|word| {
            word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
        })
}

/// Whether `text` has a dash, an ellipsis or a spaced hyphen, in one pass.
pub(super) fn has_pause_mark(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.iter().enumerate().any(|(at, &byte)| match byte {
        // The three marks all start with this byte.
        0xE2 => text[at..].starts_with(['—', '–', '…']),
        b'-' => at > 0 && bytes[at - 1] == b' ' && bytes.get(at + 1) == Some(&b' '),
        b'.' => bytes[at + 1..].starts_with(b".."),
        _ => false,
    })
}

/// Dashes and ellipses read as commas. A hyphen inside a word, and a full stop that ends a
/// sentence, stay as they are.
pub(super) fn pauses(text: &str) -> std::borrow::Cow<'_, str> {
    let spaced = text.replace(" - ", ", ").replace("...", ",");
    let mut marked = spaced.replace(['—', '–', '…'], ",");
    while marked.contains(", ,") || marked.contains(" ,") {
        marked = marked.replace(", ,", ",").replace(" ,", ",");
    }
    if marked == text {
        text.into()
    } else {
        marked.into()
    }
}

pub(super) fn snippet_window(text: &str) -> String {
    let text = text.trim();
    let end = text
        .char_indices()
        .nth(SNIPPET_MAX_CHARS)
        .map_or(text.len(), |(index, _)| index);
    text[..end].to_owned()
}
