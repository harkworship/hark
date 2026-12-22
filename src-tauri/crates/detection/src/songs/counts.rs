//! Whether a number counts something ("three deacons") and so names no hymn.

use super::numbers::{hymn_value, NUMBER_TAIL};
use crate::direct::parser::{among as is_any, Kind, Token};

/// Plural nouns that don't end in "s".
const IRREGULAR_PLURALS: &[&str] = &["people", "men", "women", "children"];

pub(super) const QUANTITY_WORDS: &[&str] = &[
    "year", "years", "percent", "people", "person", "time", "times", "day", "days", "week",
    "weeks", "month", "months", "minute", "minutes", "hour", "hours", "dollar", "dollars",
    "member", "members", "verse", "verses", "stanzas", "second", "seconds", "copy", "copies", "am",
    "pm", "thousand", "million", "billion",
];

/// "twenty of us" or "twenty people" counts heads, so it's no part of a hymn
/// number said before it.
pub(super) fn counted(tokens: &[Token<'_>], end: usize) -> bool {
    tokens
        .get(end)
        .is_some_and(|token| token.is_any(&["of", "us", "them", "you"]))
        || counted_noun(tokens, end)
}

/// Whether "o'clock", "a.m." or "p.m." follows the number ending at `end`: a time, no hymn.
pub(super) fn tells_time(tokens: &[Token<'_>], end: usize) -> bool {
    tokens
        .get(end)
        .is_some_and(|token| token.is_any(&["o'clock", "o’clock", "oclock"]))
        || tokens
            .get(end)
            .is_some_and(|token| token.is_any(&["a", "p"]))
            && tokens
                .get(end + 1)
                .is_some_and(|token| token.kind == Kind::Stop)
            && tokens
                .get(end + 2)
                .is_some_and(|token| token.is_any(&["m"]))
}

/// A noun after a number that makes it a count, with no "of" or "us" to read
/// as a hymn book or a congregation.
pub(super) fn counted_noun(tokens: &[Token<'_>], end: usize) -> bool {
    tokens.get(end).is_some_and(|token| {
        token.is_any(&[
            "people", "persons", "men", "women", "children", "kids", "members", "souls", "years",
            "times", "others", "seconds", "minutes", "hours", "days", "weeks", "months",
        ])
    })
}

/// "people of God" and "men and women" after a number call the room to stand,
/// where "3 people" counts them.
fn calls_the_room(tokens: &[Token<'_>], at: usize) -> bool {
    let word = |offset: usize, options: &[&str]| {
        tokens
            .get(at + offset)
            .is_some_and(|token| token.is_any(options))
    };
    word(0, &["people"]) && word(1, &["of"]) && word(2, &["god"])
        || word(0, &["men", "women", "boys", "girls"])
            && word(1, &["and"])
            && word(2, &["men", "women", "boys", "girls"])
}

/// Words that put a number in front of them to count something, even with no
/// plural noun after: "2 more", "1 quick thing".
const COUNT_MODIFIERS: &[&str] = &[
    "more",
    "quick",
    "new",
    "extra",
    "other",
    "brief",
    "short",
    "little",
    "small",
    "big",
    "last",
    "final",
    "additional",
    "special",
];

/// Plurals said to the room, which a number can precede in a call.
const ROOM_PLURALS: &[&str] = &[
    "brothers",
    "sisters",
    "friends",
    "saints",
    "brethren",
    "folks",
    "everyone",
    "everybody",
    "church",
    "ladies",
    "gentlemen",
    "guys",
];

/// Whether the number ending at `end` in `tokens` counts something, so it is
/// no hymn number: "2 more announcements", "3 new members", "1 o'clock". Read
/// the same for a first number and for the number after a correction.
pub(super) fn counts_after_fix(tokens: &[Token<'_>], end: usize) -> bool {
    if counted(tokens, end) {
        return true;
    }
    let Some(token) = tokens.get(end) else {
        return false;
    };
    let Kind::Word(word) = token.kind else {
        return matches!(token.kind, Kind::Number(_) | Kind::Colon);
    };
    // "hymn 60, sorry, 63 verse 3" picks a verse.
    if token.is_any(&["verse", "verses", "stanza", "stanzas"]) {
        return hymn_value(tokens, end + 1).is_none();
    }
    if token.is_any(QUANTITY_WORDS)
        || token.is_any(COUNT_MODIFIERS)
        || token.is_any(&["o'clock", "o’clock", "oclock"])
    {
        return true;
    }
    word.starts_with(char::is_lowercase)
        && !token.is_any(NUMBER_TAIL)
        && !token.is_any(ROOM_PLURALS)
        && !word.contains(['\'', '’'])
        && (is_any(word, IRREGULAR_PLURALS)
            || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss"))
}

/// Whether a lowercase plural noun comes at `end`, as in "3 deacons".
pub(super) fn plural_after(tokens: &[Token<'_>], end: usize, text: &str) -> bool {
    tokens.get(end).is_some_and(|token| match token.kind {
        Kind::Word(word) => {
            text[token.start..].starts_with(char::is_lowercase)
                && !token.is_any(NUMBER_TAIL)
                // "let's" and "that's" are not plurals.
                && !word.contains(['\'', '’'])
                && (is_any(word, IRREGULAR_PLURALS)
                    || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss"))
        }
        _ => false,
    })
}

/// Whether the held number, one token at the start of `tokens`, counts
/// something: "2 minutes long", "2 times" or "3 people". A hymn number
/// released by the next fragment gets the same check as one said in one,
/// where a plural noun only counts when the number was not called.
pub(super) fn counts_something(tokens: &[Token<'_>], text: &str, called: bool) -> bool {
    // "2 verses of" counts, whatever was said before.
    let of_verses = tokens.get(1).is_some_and(|token| {
        token.is_any(&["verse", "verses", "stanza", "stanzas", "chorus", "choruses"])
    }) && tokens.get(2).is_some_and(|token| token.is_word("of"));
    // "children, please rise" after a call is the congregation being addressed.
    let address = called && tokens.get(2).is_some_and(|token| token.kind == Kind::Comma);
    // "9 of 10" counts a series, where "9 of the Sankey" names a hymn book.
    let of_a_number = tokens.get(1).is_some_and(|token| token.is_word("of"))
        && tokens.get(2).is_some_and(Token::is_number);
    of_a_number
        || of_verses
        || tells_time(tokens, 1)
        || !calls_the_room(tokens, 1)
            && (!address && counted_noun(tokens, 1) || !called && plural_after(tokens, 1, text))
}
