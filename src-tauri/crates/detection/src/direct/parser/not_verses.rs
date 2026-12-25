//! Numbers after a book or a chapter that name no verse: times, counts and labels.

use super::address::{address, chapter_word, verse_word, Address, Also};
use super::gaps::{explained_gap, GAP_WORDS, HEDGES};
use super::numbers::consume_number_at;
use super::ranges::{bare_verse, explicit_verse_number, soft_run};
use super::room::ADDRESS_WORDS;
use super::tokens::{pause, Kind, Token};

/// Words after "9:30" that make it a time: "on Sunday", "service", "a.m.",
/// "this evening".
pub(super) fn time_talk(tokens: &[Token<'_>], at: usize) -> bool {
    let Some(token) = tokens.get(at) else {
        return false;
    };
    let word_at = |offset: usize, word: &str| {
        tokens
            .get(at + offset)
            .is_some_and(|next| next.is_word(word))
    };
    token.is_any(&[
        "on",
        "tonight",
        "tomorrow",
        "sharp",
        "o'clock",
        "o’clock",
        "prompt",
        "gmt",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "service",
        "meeting",
        "am",
        "pm",
    ]) || (token.is_word("this") && word_at(1, "evening"))
        || (token.is_any(&["a", "p"])
            && tokens
                .get(at + 1)
                .is_some_and(|stop| stop.kind == Kind::Stop)
            && word_at(2, "m"))
}

pub(super) fn quantity_word(token: &Token<'_>) -> bool {
    token.is_any(&[
        "am",
        "pm",
        "people",
        "men",
        "women",
        "brothers",
        "sisters",
        "souls",
        "members",
        "students",
        "families",
        "volunteers",
        "years",
        "days",
        "hours",
        "minutes",
        "seconds",
        "times",
        "things",
        "places",
        "other",
        "others",
        "more",
        "weeks",
        "months",
        "kids",
        "children",
        "dollars",
        "percent",
        // "Mark 4.5 million" is money.
        "thousand",
        "million",
        "billion",
        // "Genesis 1 1 year" and "Luke 2 10 cedis" count too.
        "year",
        "day",
        "hour",
        "minute",
        "week",
        "month",
        "time",
        "thing",
        // "From this verse seven lessons". One "part", "point" or "lesson" is left out:
        // "Romans 8 part 2" names the chapter.
        "words",
        "lessons",
        "parts",
        "points",
        "place",
        "person",
        "man",
        "woman",
        "child",
        "kid",
        "olds",
        "o'clock",
        "o’clock",
        "dollar",
        "cedi",
        "cedis",
        "pesewa",
        "pesewas",
        "naira",
        "kobo",
        "pound",
        "pounds",
        "pence",
        "mile",
        "miles",
        "tonight",
    ])
}

/// Words that say what the number after them counts, so it is no verse.
pub(super) const LABELS: &[&str] = &[
    "hymn", "hymns", "number", "no", "page", "pages", "song", "songs",
];

/// Whether `pair` read as "chapter verse" is a clock time like "10 30".
pub(crate) fn clock_like(chapter: i32, verse: i32) -> bool {
    (1..=12).contains(&chapter) && (0..60).contains(&verse) && verse % 5 == 0
}

/// Whether the words after an address give a second verse that only a gap
/// nothing explains separates it from the first ("3 16, uh, 3 17", "8 28,
/// um, verse 38"), or hedge it. The second can be a bare number, "verse N" or
/// "chapter N verse M". Reaches over pauses and up to eight words, and stops at
/// a full stop. The same verse said again is a repeat.
pub(super) fn unused_second(
    tokens: &[Token<'_>],
    from: usize,
    grouped: bool,
    (chapter, verse, top): (Option<i32>, i32, i32),
    also: Also,
) -> bool {
    let mut words = 0;
    for (at, token) in tokens.iter().enumerate().skip(from) {
        let starts_number = matches!(token.kind, Kind::Number(_) | Kind::Ordinal(_))
            || (token.is_number() && !verse_word(token));
        if token.kind == Kind::Stop {
            return false;
        }
        if matches!(token.kind, Kind::Word(_)) && token.is_any(HEDGES) {
            return true;
        }
        let (lead, rest) = (&tokens[from..at], &tokens[at..]);
        #[allow(clippy::if_not_else, reason = "the common case first")]
        if !(starts_number || verse_word(token) || chapter_word(token)) {
            match token.kind {
                Kind::Word(_) => words += 1,
                Kind::Comma | Kind::Dash | Kind::Colon | Kind::Other => {}
                _ => return false,
            }
        } else {
            // "John 3:16, it's 4 16" is the time, not another verse.
            let said: Vec<&Token<'_>> = lead.iter().filter(|t| !pause(t)).collect();
            let said_it = match said[..] {
                [only] => only.is_any(&["it's", "its"]),
                [first, second] => first.is_word("it") && second.is_word("is"),
                _ => false,
            };
            if lead.last().is_some_and(|label| label.is_any(LABELS))
                || said_it && starts_number && bare_pair(rest)
            {
                return false;
            }
            let second = match address(rest, grouped) {
                Some((
                    Address::Verse {
                        chapter: said,
                        first,
                        ..
                    },
                    _,
                )) if !verse_talk(rest) => {
                    let time = starts_number
                        && bare_pair(rest)
                        && said
                            .is_some_and(|said| clock_like(said, first) && Some(said) != chapter);
                    (!time).then_some((said, first))
                }
                _ if starts_number => match bare_verse(rest, false) {
                    Some(Address::Verse { first, .. }) if first <= 176 => Some((None, first)),
                    _ => None,
                },
                _ => None,
            };
            let Some((said, first)) = second else {
                words += 1;
                if starts_number || words > GAP_WORDS {
                    return false;
                }
                continue;
            };
            let same_chapter = said.is_none_or(|said| Some(said) == chapter);
            let repeat = (verse..=top).contains(&first) && same_chapter
                || also.contains(said.or(chapter), first);
            // "John 3:16, not 3:17" keeps the first, as "hymn 72, not 73" does.
            // A word of address before the "not" changes nothing: "3:16, church, not 3:17".
            let mut said = lead
                .iter()
                .filter(|t| !pause(t) && !t.is_any(ADDRESS_WORDS))
                .peekable();
            let contrast = said.peek().is_some() && said.all(|t| t.is_word("not"));
            // "8:28, um, and verse 29" is explained by its "and", as it is without the filler.
            let said_gap = &lead[soft_run(lead, 0).0..];
            return !repeat && !explained_gap(said_gap, true) && !contrast;
        }
        if words > GAP_WORDS {
            return false;
        }
    }
    false
}

/// Whether the numbers at the start of `suffix`, said after a correction,
/// read as a clock time and not a chapter and verse. Words that fix the hour
/// ("already", "o'clock") settle it. After "it's" a pair that is not in the
/// chapter said, or "10 to 12", is a time.
pub(crate) fn reads_as_time(suffix: &[Token<'_>], its: bool, chapter: Option<i32>) -> bool {
    let Some((hour, after)) = consume_number_at(suffix, 0) else {
        return false;
    };
    // "it's 10 to 12" is a time, not a range of verses.
    if its
        && suffix
            .get(after)
            .is_some_and(|word| word.is_any(&["to", "past"]))
        && consume_number_at(suffix, after + 1).is_some()
    {
        return true;
    }
    let colon = suffix
        .get(after)
        .is_some_and(|token| token.kind == Kind::Colon);
    let Some((minute, end)) = consume_number_at(suffix, after + usize::from(colon)) else {
        return false;
    };
    let clock = suffix.get(end).is_some_and(|word| {
        word.is_any(&[
            "already",
            "now",
            "sharp",
            "o'clock",
            "o’clock",
            "am",
            "pm",
            "yet",
        ])
    }) || time_talk(suffix, end);
    let round = (1..=12).contains(&hour) && minute < 60 && minute % 5 == 0;
    clock || (its && colon && round && Some(hour) != chapter)
}

/// Whether "it's" or "it is" is said among the first words of `tokens`.
pub(crate) fn says_its(tokens: &[Token<'_>]) -> bool {
    let lead = &tokens[..tokens.len().min(6)];
    lead.iter().any(|token| token.is_any(ITS))
        || lead
            .windows(2)
            .any(|pair| pair[0].is_word("it") && pair[1].is_word("is"))
}

pub(super) const ITS: &[&str] = &["it's", "it’s", "its"];

/// Whether the numbers at the start of `tokens` carry no mark that says chapter
/// and verse: "11 30" has none, where "3:17" and "chapter 4 verse 5" do.
pub(crate) fn bare_pair(tokens: &[Token<'_>]) -> bool {
    !tokens.iter().take(4).any(|token| {
        token.kind == Kind::Colon
            || chapter_word(token)
            || verse_word(token)
            || token.is_word("colon")
    })
}

/// `tokens` without a leading "it's" or "it is".
pub(crate) fn skip_its<'a, 'text>(tokens: &'a [Token<'text>]) -> &'a [Token<'text>] {
    match tokens {
        [its, rest @ ..] if its.is_any(ITS) => rest,
        [it, is, rest @ ..] if it.is_word("it") && is.is_word("is") => rest,
        _ => tokens,
    }
}

/// "verse 2 people were healed", "verse 3 again" and "verse one word at a time" are talk, not a
/// verse.
pub(crate) fn verse_talk(tokens: &[Token<'_>]) -> bool {
    let Some((_, after)) = tokens
        .first()
        .filter(|token| verse_word(token))
        .and_then(|_| explicit_verse_number(tokens, 1))
    else {
        return false;
    };
    match &tokens[after..] {
        [word, at, ..] if word.is_word("word") => at.is_word("at"),
        [tail, ..] => quantity_word(tail) || tail.is_any(&["of", "again"]),
        [] => false,
    }
}

/// Said after "Book C V" these end in "s" but are not nouns. "John 3 16 says"
/// is a verse, and "Matthew 25 10 virgins" is a count.
pub(super) const NOT_PLURALS: &[&str] = &[
    "says",
    "tells",
    "reads",
    "teaches",
    "declares",
    "reminds",
    "promises",
    "states",
    "shows",
    "gives",
    "speaks",
    "reveals",
    "calls",
    "commands",
    "warns",
    "assures",
    "proclaims",
    "goes",
    "means",
    "begins",
    "continues",
    "comes",
    "makes",
    "works",
    "ends",
    "starts",
    "instructs",
    "urges",
    "offers",
    "holds",
    "brings",
    "keeps",
    "takes",
    "does",
    "always",
    "sometimes",
    "perhaps",
    "its",
    "yes",
    "opens",
    "closes",
    "describes",
    "explains",
];

/// "Matthew 25 10 virgins" and "Matthew 14 5 loaves": two bare numbers and a
/// lowercase plural noun. A verb or a name ("says", "Moses", "Jesus") is not one.
fn plural_noun(word: &str) -> bool {
    word.starts_with(char::is_lowercase)
        && (matches!(word, "sheep" | "fish" | "oxen")
            || word.len() > 3
                && word.ends_with('s')
                && !["ss", "us", "is", "as", "os"]
                    .iter()
                    .any(|end| word.ends_with(end))
                && !NOT_PLURALS.contains(&word))
}

/// Whether a plural noun follows the chapter number at the start of `tail`: "Romans 2 letters".
pub(crate) fn plural_after_number(tail: &[Token<'_>]) -> bool {
    let at = usize::from(tail.first().is_some_and(chapter_word));
    consume_number_at(tail, at).is_some_and(|(_, after)| {
        matches!(tail.get(after).map(|token| token.kind), Some(Kind::Word(word)) if plural_noun(word))
    })
}

/// Whether `tokens` open with "C V" said with no colon, comma or "verse", and
/// a plural noun right after it. That is a count more often than a verse.
pub(crate) fn counts_plural(tokens: &[Token<'_>]) -> bool {
    let Some((_, after_chapter)) = consume_number_at(tokens, 0) else {
        return false;
    };
    let Some((_, after_verse)) = consume_number_at(tokens, after_chapter) else {
        return false;
    };
    let noun = tokens.get(after_verse).map(|token| token.kind);
    matches!(noun, Some(Kind::Word(word)) if plural_noun(word))
}
