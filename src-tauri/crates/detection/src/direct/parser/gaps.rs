//! What stands between one item and the next, and whether it explains them both.

use super::address::address;
use super::ranges::RANGE_LEADS;
use super::refusals::called_run;
use super::tokens::{lower_words, Kind, Token};

/// Words that hedge an address said just before them.
pub(crate) const HEDGES: &[&str] = &["maybe", "possibly", "perhaps", "or"];

/// Connectors that join one item to the next, longest first.
const CONNECTORS: &[&str] = &[
    "and also",
    "and then",
    "as well as",
    "followed by",
    "after that",
    "and",
    "then",
    "next",
    "plus",
    "also",
    "with",
];

/// Words that only call the next item, said after a connector.
const CALL_PHRASES: &[&str] = &[
    "we sing",
    "we'll sing",
    "we will sing",
    "let's sing",
    "let us sing",
    "sing",
    "we read",
    "turn to",
    "read",
    "hymn",
    "number",
    "verse",
    "chapter",
];

/// `words` without the leading phrase from `list`, if one starts it.
fn strip_phrase<'a>(words: &'a str, list: &[&str]) -> Option<&'a str> {
    list.iter()
        .find_map(|phrase| {
            words
                .strip_prefix(phrase)
                .filter(|rest| rest.is_empty() || rest.starts_with(' '))
        })
        .map(str::trim_start)
}

/// Whether the tokens between one item and the next say only how they join:
/// after dropping punctuation, a short connector and nothing else, or a
/// connector and then only call words. A range lead counts when `range` is
/// set, since a number follows. Anything else is a gap nothing explains, so
/// the first item can't be trusted: fillers, asides, hedges, corrections and
/// words that only look like a reason ("in fact", "of course").
pub(crate) fn explained_gap(gap: &[Token<'_>], range: bool) -> bool {
    let words = lower_words(gap).join(" ");
    if words.is_empty() {
        return range && gap.iter().any(|token| token.kind == Kind::Dash);
    }
    let words = words.as_str();
    if range && RANGE_LEADS.contains(&words) {
        return true;
    }
    let Some(mut rest) = strip_phrase(words, CONNECTORS) else {
        return false;
    };
    while !rest.is_empty() {
        if let Some(after) = strip_phrase(rest, CALL_PHRASES) {
            rest = after;
        } else {
            let (word, after) = rest.split_once(' ').unwrap_or((rest, ""));
            if !names_a_book_word(word) {
                return false;
            }
            rest = after;
        }
    }
    true
}

/// Whether a fragment opens with a connector ("and also", "then"), which says
/// the item before it and the one after it were asked for together.
pub(crate) fn opens_with_connector(tokens: &[Token<'_>]) -> bool {
    let lead: Vec<String> = lower_words(tokens).into_iter().take(3).collect();
    strip_phrase(&lead.join(" "), CONNECTORS).is_some()
}

/// What sits between two references where the second names its book.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Between {
    /// A few words nothing explains: the first is a guess.
    Unexplained,
    /// A hedge: neither one is sure.
    Hedged,
    /// Only "not": the second is what was set aside, and the first stands.
    Refused,
}

/// For a reference followed by another that names its book: `None` when nothing sits between
/// them to doubt (a pause, a full stop, a connector, a repeat), otherwise the [`Between`] it is.
pub(crate) fn unexplained_gap(tokens: &[Token<'_>], from: usize, to: usize) -> Option<Between> {
    let span: Vec<Token<'_>> = tokens
        .iter()
        .filter(|t| t.start >= from && t.end <= to)
        .copied()
        .collect();
    let (_, after) = address(&span, false)?;
    // "John 3:16, church, and Romans 5:8" reads as it does without the address, as the same gap
    // does in `unused_second`. A filler is no address and is left in, so it still shows a doubt.
    let gap = &span[after..];
    let gap = &gap[called_run(gap)..];
    let spoken = gap
        .iter()
        .filter(|t| matches!(t.kind, Kind::Word(_)))
        .count();
    // A second that names its book may start a new thought after a longer gap.
    if spoken == 0 || spoken > 4 || gap.iter().any(|t| t.kind == Kind::Stop) {
        return None;
    }
    if gap.iter().any(|t| t.is_any(HEDGES)) {
        return Some(Between::Hedged);
    }
    if spoken == 1 && gap.iter().any(|t| t.is_word("not")) {
        return Some(Between::Refused);
    }
    (!explained_gap(gap, false)).then_some(Between::Unexplained)
}

/// How many words may sit between two items before they are no longer one
/// thought: an aside like "as a matter of fact" fits, a new sentence does not.
pub(crate) const GAP_WORDS: usize = 8;

/// Whether `word` is a book of the Bible, as in "and Romans".
pub(super) fn names_a_book_word(word: &str) -> bool {
    word.len() > 2
        && !crate::direct::automaton::BookMatcher::shared()
            .find_books(word)
            .is_empty()
}
