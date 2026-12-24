//! Numbers as they are spoken: "eighth", "twenty three", "one hundred and nineteen".

use super::address::{chapter_word, verse_word};
use super::ranges::explicit_verse_number;
use super::tokens::{lex, Kind, Token};

pub(crate) fn ordinal(word: &str) -> Option<i32> {
    [
        (1, "first", "1st"),
        (2, "second", "2nd"),
        (3, "third", "3rd"),
    ]
    .into_iter()
    .find(|&(_, spoken, written)| {
        word.eq_ignore_ascii_case(spoken) || word.eq_ignore_ascii_case(written)
    })
    .map(|(value, _, _)| value)
}

/// "eighth", "twentieth" or "8th" as a number, for chapters said as
/// ordinals. `ordinal` above covers only the three that start book names.
pub(super) fn chapter_ordinal(word: &str) -> Option<i32> {
    const ORDINALS: [&str; 19] = [
        "first",
        "second",
        "third",
        "fourth",
        "fifth",
        "sixth",
        "seventh",
        "eighth",
        "ninth",
        "tenth",
        "eleventh",
        "twelfth",
        "thirteenth",
        "fourteenth",
        "fifteenth",
        "sixteenth",
        "seventeenth",
        "eighteenth",
        "nineteenth",
    ];
    const TENS: [&str; 8] = [
        "twentieth",
        "thirtieth",
        "fortieth",
        "fiftieth",
        "sixtieth",
        "seventieth",
        "eightieth",
        "ninetieth",
    ];
    if let Some(digits) = ["st", "nd", "rd", "th"]
        .iter()
        .find_map(|suffix| word.strip_suffix(suffix))
        .filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return digits.parse().ok();
    }
    let position = |list: &[&str]| {
        list.iter()
            .position(|candidate| word.eq_ignore_ascii_case(candidate))
            .and_then(|index| i32::try_from(index).ok())
    };
    position(&ORDINALS)
        .map(|index| index + 1)
        .or_else(|| position(&TENS).map(|index| 20 + 10 * index))
}

/// The chapter in "the eighth chapter of" or "chapter eight of", when
/// `before` ends with one of them. `before` is every token ahead of a book
/// name, and `text` is what they were cut from.
pub(crate) fn chapter_before(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let rest = before_of(tokens)?;
    match rest {
        [before @ .., chapter] if chapter_word(chapter) => {
            ordinal_at_end(before, text).map(|(number, _)| number)
        }
        _ => number_after(rest, chapter_word, consume_number_at),
    }
}

/// The order `tokens` ends on, as in "eighth", "twenty-first" or "one hundred and fifth", and
/// the token it starts at.
pub(super) fn ordinal_at_end(tokens: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let (last, rest) = tokens.split_last()?;
    let unit = chapter_ordinal(&text[last.start..last.end])?;
    let ends_on = |rest: &[Token<'_>], kind: Kind<'_>| rest.last().is_some_and(|token| token.kind == kind);
    let number_at = |end: usize| Some((spoken(tokens, end.checked_sub(1)?)?, end - 1));
    // "Twenty-first", but "chapter twenty, first verse" when "chapter" comes before.
    let (number, start) = number_at(rest.len() - usize::from(ends_on(rest, Kind::Dash)))
        .filter(|&(tens, at)| {
            unit < 10
                && (20..100).contains(&tens)
                && tens % 10 == 0
                && !(at > 0 && chapter_word(&tokens[at - 1]))
        })
        .map_or((unit, rest.len()), |(tens, at)| (tens + unit, at));
    let joined = start - usize::from(tokens[..start].last().is_some_and(|token| token.is_word("and")));
    let Some((100, hundred)) = number_at(joined).filter(|_| number < 100) else {
        return Some((number, start));
    };
    Some(match number_at(hundred).filter(|(count, _)| (1..10).contains(count)) {
        Some((count, at)) => (100 * count + number, at),
        None => (100 + number, hundred),
    })
}

/// The verse in "verse 5 of", when `before` ends with it. `before` is every
/// token ahead of a book name.
pub(crate) fn verse_before(tokens: &[Token<'_>]) -> Option<i32> {
    number_after(before_of(tokens)?, verse_word, explicit_verse_number)
}

/// The tokens before a closing "of".
fn before_of<'a, 'b>(tokens: &'a [Token<'b>]) -> Option<&'a [Token<'b>]> {
    match tokens {
        [rest @ .., last] if last.is_word("of") => Some(rest),
        _ => None,
    }
}

/// The number a marker word ("chapter", "verse") in the last few tokens of `rest` takes, when
/// it ends `rest`.
fn number_after(
    rest: &[Token<'_>],
    is_marker: impl Fn(&Token<'_>) -> bool,
    read: impl Fn(&[Token<'_>], usize) -> Option<(i32, usize)>,
) -> Option<i32> {
    let at = rest.len().saturating_sub(4);
    let from = rest[at..].iter().rposition(is_marker)? + at;
    read(rest, from + 1)
        .filter(|&(_, end)| end == rest.len())
        .map(|(number, _)| number)
}

pub fn parse_spoken_number(word: &str) -> Option<i32> {
    const SMALL: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    const TENS: [&str; 8] = [
        "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];
    if !(3..=9).contains(&word.len()) {
        return None;
    }
    if word.eq_ignore_ascii_case("hundred") {
        return Some(100);
    }
    if let Some(index) = SMALL
        .iter()
        .position(|candidate| word.eq_ignore_ascii_case(candidate))
    {
        return i32::try_from(index).ok();
    }
    let index = TENS
        .iter()
        .position(|candidate| word.eq_ignore_ascii_case(candidate))?;
    Some(20 + 10 * i32::try_from(index).ok()?)
}

pub(super) fn spoken(tokens: &[Token<'_>], index: usize) -> Option<i32> {
    match tokens.get(index)?.kind {
        Kind::Word(word) => parse_spoken_number(word),
        _ => None,
    }
}

fn under_hundred(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let value = spoken(tokens, start)?;
    if (20..100).contains(&value) && value % 10 == 0 {
        let mut unit = start + 1;
        if let Some(dash) = tokens.get(unit) {
            if dash.kind == Kind::Dash
                && dash.start == tokens[start].end
                && tokens
                    .get(unit + 1)
                    .is_some_and(|next| next.start == dash.end)
            {
                unit += 1;
            }
        }
        if let Some(ones) = spoken(tokens, unit).filter(|value| (1..=9).contains(value)) {
            return Some((value + ones, unit + 1));
        }
    }
    Some((value, start + 1))
}

pub(crate) fn consume_number_at(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let token = tokens.get(start)?;
    if let Kind::Number(value) = token.kind {
        return Some((value, start + 1));
    }
    let hundred = if token.is_word("hundred") {
        Some((100, start + 1))
    } else if tokens
        .get(start + 1)
        .is_some_and(|next| next.is_word("hundred"))
    {
        let multiplier = if token.is_word("a") {
            Some(1)
        } else {
            spoken(tokens, start)
        };
        multiplier
            .filter(|value| (1..=9).contains(value))
            .map(|value| (value * 100, start + 2))
    } else {
        None
    };
    if let Some((value, end)) = hundred {
        let remainder =
            end + usize::from(tokens.get(end).is_some_and(|token| token.is_word("and")));
        return Some(
            under_hundred(tokens, remainder)
                .filter(|(number, _)| *number < 100)
                .map_or((value, end), |(number, end)| (value + number, end)),
        );
    }
    under_hundred(tokens, start)
}

pub(crate) fn number_prefix(text: &str) -> Option<(i32, &str)> {
    prefix(text, consume_number_at)
}

/// [`number_prefix`] for a verse, which "one oh five" may name in Psalm 119.
pub(crate) fn verse_prefix(text: &str) -> Option<(i32, &str)> {
    prefix(text, explicit_verse_number)
}

fn prefix(
    text: &str,
    read: impl Fn(&[Token<'_>], usize) -> Option<(i32, usize)>,
) -> Option<(i32, &str)> {
    let mut head = [Token {
        kind: Kind::Other,
        start: 0,
        end: 0,
    }; 6];
    let count = head
        .iter_mut()
        .zip(lex(text))
        .map(|(slot, token)| *slot = token)
        .count();
    let (number, end) = read(&head[..count], 0)?;
    Some((number, &text[head[end - 1].end..]))
}

pub(crate) fn grouped_hundreds(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let hundreds = spoken(tokens, start).filter(|value| (1..=9).contains(value))?;
    let (tail, end) = if tokens
        .get(start + 1)
        .is_some_and(|token| token.is_word("oh"))
    {
        (
            spoken(tokens, start + 2).filter(|value| (0..=9).contains(value))?,
            start + 3,
        )
    } else if let Some(tens) = spoken(tokens, start + 1).filter(|value| (0..=9).contains(value)) {
        (
            10 * tens + spoken(tokens, start + 2).filter(|value| (0..=9).contains(value))?,
            start + 3,
        )
    } else {
        let (value, end) = under_hundred(tokens, start + 1)?;
        if !(10..100).contains(&value) {
            return None;
        }
        (value, end)
    };
    Some((100 * hundreds + tail, end))
}
