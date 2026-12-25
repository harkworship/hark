//! Finds the "verse" that goes with a chapter in the words said after it.

use super::address::{chapter_talk, chapter_word, verse_separator, verse_word, Address, Talk};
use super::not_verses::{quantity_word, verse_talk, NOT_PLURALS};
use super::numbers::chapter_ordinal;
use super::ranges::{explicit_verse_number, verse_range};
use super::room::address_len;
use super::tokens::{pause, Kind, Token};
use crate::direct::detector::song_word;
use crate::direct::past_talk::points_back;

/// How many tokens after a chapter its verse may be said in, as when the next fragment brings it.
const REACH: usize = 10;

/// Where the "verse" that goes with a chapter comes in the words after it.
pub(super) fn verse_marker(rest: &[Token<'_>]) -> Option<usize> {
    let lead = lead_len(rest);
    if rest.get(lead).is_some_and(verse_separator) {
        return (!of_a_song(rest, lead)).then_some(lead);
    }
    said_on(rest)
}

/// "The eighth chapter of Romans. Look at verse 28": the verse said after the name.
pub(crate) fn verse_said_on(tail: &[Token<'_>], chapter: i32) -> Option<Address> {
    let (verse, after) = explicit_verse_number(tail, verse_marker(tail)? + 1)?;
    Some(verse_range(tail, verse, after, Some(chapter)))
}

/// Words that can sit between a chapter and "verse": "Romans 8, and from
/// verse 28". Anything else, as in "Psalm 23 we sang verse 3", is talk.
fn leads_to_verse(token: &Token<'_>) -> bool {
    token.kind == Kind::Comma
        || token.is_any(&[
            "and",
            "at",
            "from",
            "in",
            "the",
            "then",
            "beginning",
            "starting",
            "reading",
            "read",
            "look",
            "looking",
            "i'm",
            "i’m",
            "i",
            "am",
            "we",
            "we're",
            "we’re",
            "we'll",
            "we’ll",
            "will",
            "are",
            "uh",
            "um",
            "er",
            "ah",
            "start",
            "begin",
            "let's",
            "let’s",
            "let",
            "us",
            "shall",
        ])
}

/// How many tokens after a chapter lead to the word "verse": the words of `leads_to_verse`
/// and a word of address between, as in "Psalm 23, church, verse 4".
fn lead_len(rest: &[Token<'_>]) -> usize {
    let mut at = 0;
    while at < 8 {
        let Some(token) = rest.get(at) else { break };
        let step = if leads_to_verse(token) {
            1
        } else {
            address_len(rest, at)
        };
        if step == 0 {
            break;
        }
        at += step;
    }
    at
}

/// "Matthew 6. Look at verse 33", "John 3, and our key text is verse 16": a sentence end or a
/// few words of talk come before the verse. They are read as they are when a pause puts them in
/// the next fragment, so a song, another number, a refusal or another day's reading breaks it.
fn said_on(rest: &[Token<'_>]) -> Option<usize> {
    let at = rest.iter().take(REACH).position(verse_word)?;
    let (between, said) = rest.split_at(at);
    if between.iter().all(pause) && said[1..].iter().all(pause) {
        return Some(at);
    }
    explicit_verse_number(said, 1).filter(|_| !verse_talk(said))?;
    // "John 3 people came" and "Mark 3 Sarah wants" name no chapter.
    let first = between.first()?;
    let of_the_chapter = pause(first)
        || leads_to_verse(first)
        || first.is_any(NOT_PLURALS)
        || chapter_talk(rest) == Talk::Clear;
    let other = |token: &Token<'_>| {
        token.is_number() || chapter_word(token) || matches!(token.kind, Kind::Ordinal(_))
    };
    let another = between
        .last()
        .is_some_and(|word| word.is_any(&["next", "last", "another", "previous"]));
    // "Psalm one hundred and nineteenth, verse one" goes on with its number.
    let counted = first.is_word("and")
        && matches!(between.get(1).map(|token| token.kind), Some(Kind::Word(word)) if chapter_ordinal(word).is_some());
    let end = said
        .iter()
        .position(|token| token.kind == Kind::Stop)
        .map_or(rest.len(), |stop| at + stop);
    (of_the_chapter
        && !quantity_word(first)
        && !another
        && !counted
        && !between.iter().any(other)
        && !by_heart(between)
        && !(0..end).any(|word| song_word(rest, word))
        && !points_back(&spoken(between), &spoken(&said[1..]), true))
    .then_some(at)
}

/// "Mark 5. His sister knows verse 3", "John, 9, has verse 1": a child's age, and the verse
/// somebody has by heart.
fn by_heart(between: &[Token<'_>]) -> bool {
    const THEY: &[&str] = &["he", "she", "his", "her", "they", "their"];
    const LEARNED: &[&str] = &[
        "know",
        "knows",
        "say",
        "said",
        "recite",
        "recited",
        "learned",
        "learnt",
        "memorised",
        "memorized",
    ];
    match between {
        [age, has] if pause(age) => has.is_any(&["has", "had"]),
        [first, .., verb] => {
            verb.is_any(LEARNED)
                && (first.is_word("will") || between.iter().any(|word| word.is_any(THEY)))
        }
        _ => false,
    }
}

/// "Psalm 23, verse two of the song": the verse is the song's. "Song" may have been cut off here,
/// since it could be the book, and leave "of the" at the end.
pub(super) fn of_a_song(rest: &[Token<'_>], marker: usize) -> bool {
    explicit_verse_number(rest, marker + 1).is_some_and(|(_, after)| {
        let owner = rest.get(after + 1..).unwrap_or_default();
        rest.get(after).is_some_and(|of| of.is_word("of"))
            && ((0..owner.len().min(3)).any(|word| song_word(owner, word))
                || matches!(owner, [the] if the.is_any(&["the", "this", "that", "our"])))
    })
}

/// `tokens` as text.
fn spoken(tokens: &[Token<'_>]) -> String {
    let piece = |token: &Token<'_>| match token.kind {
        Kind::Word(word) => format!(" {word}"),
        Kind::Number(number) => format!(" {number}"),
        Kind::Stop => ".".into(),
        _ => ",".into(),
    };
    tokens.iter().map(piece).collect()
}
