//! The verse a sentence names: "let's go to verse five", but not "this verse two weeks ago".

use crate::direct::parser::{consume_number_at, tokenize, verse_prefix, Kind, Token};

/// The first verse named in `text`, which is lowercase, with the words before "verse" and those
/// after its number. "Verse" with no number after it names none, and a number that counts
/// something ("read this verse one more time") is passed over.
pub(super) fn named_verse(text: &str) -> Option<(&str, i32, &str)> {
    for (at, word) in text.match_indices("verse") {
        let (before, after) = (&text[..at], &text[at + word.len()..]);
        // "Universe two" says no verse.
        if before.ends_with(char::is_alphanumeric) {
            continue;
        }
        let several = after.starts_with("s ");
        let Some((number, rest)) =
            after.trim_start_matches('s').strip_prefix(' ').and_then(verse_prefix)
        else {
            if several {
                continue;
            }
            return None;
        };
        if !only_counts(before, number, &tokenize(rest)) {
            return (1..=176).contains(&number).then_some((before, number, rest));
        }
    }
    None
}

/// Whether `number`, said after "verse", counts what comes `after` it: "one more time", "two
/// weeks ago". Words a verse can open with ("Men of Israel", "More to be desired"), or that say
/// what it does ("verse 5 points to Jesus"), count only after "this verse" and the like.
fn only_counts(before: &str, number: i32, after: &[Token<'_>]) -> bool {
    const POINTERS: &[&str] = &[
        "this", "that", "these", "those", "the", "each", "every", "same", "a", "my", "your", "our",
    ];
    const TIMES: &[&str] =
        &["times", "seconds", "minutes", "hours", "days", "weeks", "months", "years"];
    const ONE_TIME: &[&str] = &["time", "second", "minute", "hour", "week", "month", "year"];
    const THINGS: &[&str] = &[
        "words", "things", "parts", "points", "lessons", "ways", "reasons", "people", "men",
        "women", "children", "brothers", "sisters",
    ];
    const ONE_THING: &[&str] =
        &["word", "thing", "part", "point", "lesson", "way", "reason", "person", "man", "woman"];

    let pointed = tokenize(before).last().is_some_and(|word| word.is_any(POINTERS));
    let after = match after {
        // "Two or three times".
        [or, rest @ ..] if or.is_any(&["or", "to"]) => {
            consume_number_at(rest, 0).map_or(rest, |(_, end)| &rest[end..])
        }
        _ => after,
    };
    let counted = |word: &Token<'_>, many: &[&str], one: &[&str]| {
        word.is_any(many) || number == 1 && word.is_any(one)
    };
    match after {
        [at, a, time, ..] if at.is_word("at") && a.is_word("a") && time.is_word("time") => true,
        [more, time, ..] if more.is_any(&["more", "last"]) && counted(time, TIMES, ONE_TIME) => {
            true
        }
        [more, ..] if pointed && more.is_any(&["more", "others"]) => true,
        [of, them, ..] if pointed && of.is_word("of") => them.is_any(&["you", "us", "them"]),
        [word, ..] if matches!(word.kind, Kind::Word(_)) => {
            counted(word, TIMES, ONE_TIME) || pointed && counted(word, THINGS, ONE_THING)
        }
        _ => false,
    }
}
