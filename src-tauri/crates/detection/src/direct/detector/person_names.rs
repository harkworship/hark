//! Books that are also people: "Pastor Mark", "John, 7:30 works for me", "Jude, 25 today".

use crate::direct::parser::{Kind, Token};
use crate::direct::verse_limits::verse_limit;

/// Books that are also first names. "John, 7:30 works for me" is a person
/// and a time, so a comma straight after the name leaves it a card.
pub(super) const NAME_BOOKS: &[i32] = &[8, 15, 17, 18, 27, 29, 30, 40, 41, 42, 43, 59, 56, 65];

/// Prophets whose names children are given now: "Little Isaiah 3 is in the creche".
/// Loose talk after one is no chapter, as after the names above.
pub(super) const GIVEN_NAMES: &[i32] = &[6, 23, 24, 32, 33, 39];

/// "Pastor Mark 6:30" is a person and a time.
const PERSON_TITLES: &[&str] = &[
    "pastor",
    "pst",
    "brother",
    "bro",
    "sister",
    "sis",
    "deacon",
    "deaconess",
    "elder",
    "rev",
    "reverend",
    "father",
    "prophet",
    "prophetess",
    "bishop",
    "evangelist",
    "apostle",
    "dr",
    "mr",
    "mrs",
    "ms",
    "uncle",
    "auntie",
    "aunty",
    "minister",
];

/// "John, 7:30 works for me" is a name, a comma and a time.
fn name_then_time(book: i32, tail: &[Token<'_>]) -> bool {
    NAME_BOOKS.contains(&book)
        && matches!(tail, [comma, next, ..] if comma.kind == Kind::Comma && next.is_number())
}

/// "Pastor Mark" is a person, and "Jude, 25 today" is an age.
pub(super) fn name_or_age(before: &str, book: i32, tail: &[Token<'_>]) -> bool {
    after_person_title(before) || age_talk(book, tail)
}

/// "Happy birthday to Jude, 25 today" is an age, and "Jude 25 this year" a
/// span of time, not Jude 25.
fn age_talk(book: i32, tail: &[Token<'_>]) -> bool {
    if verse_limit(book, 2).is_some() {
        return false;
    }
    let mut words = tail.iter().skip_while(|token| token.kind == Kind::Comma);
    words.next().is_some_and(Token::is_number)
        && words.next().is_some_and(|word| {
            word.is_any(&["today", "year", "years", "old"])
                || word.is_word("this") && words.next().is_some_and(|next| next.is_word("year"))
        })
}

/// A first-name book that is a person: "John, 7:30 works for me" or "tell John".
pub(super) fn name_talk(book: i32, before: &str, tail: &[Token<'_>]) -> bool {
    name_then_time(book, tail) || after_person_verb(book, before)
}

/// "Tell John nine thirty" names a person, so it is a card at most.
fn after_person_verb(book: i32, before: &str) -> bool {
    const VERBS: &[&str] = &[
        "tell", "told", "meet", "met", "ask", "asked", "call", "called", "see", "saw", "thank",
    ];
    NAME_BOOKS.contains(&book)
        && before
            .split_whitespace()
            .next_back()
            .is_some_and(|word| VERBS.iter().any(|verb| word.eq_ignore_ascii_case(verb)))
}

/// "Pastor Mark" is a person. "My brother, Romans 5 8" is an address, so a
/// comma after the title ends it.
pub(super) fn after_person_title(before: &str) -> bool {
    before
        .split_whitespace()
        .next_back()
        .filter(|word| !word.ends_with([',', '.', ';']))
        .map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric()))
        .is_some_and(|word| {
            PERSON_TITLES
                .iter()
                .any(|title| word.eq_ignore_ascii_case(title))
        })
}
