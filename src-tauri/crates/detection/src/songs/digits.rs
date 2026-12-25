//! Numbers read out a digit at a time or in parts: "3, 3, 0", "one oh five", "4 hundred and 9".

use super::counts::counts_after_fix;
use super::numbers::hymn_value;
use super::SongQuery;
use crate::direct::parser::{consume_number_at, tokenize, Kind, Token};

/// A one-digit number whose next fragment is only more digits, as in "hymn number five,"
/// then "six, two.": the digits are one number, or no hymn when they make none. Without a
/// stop after them, more digits may still come, so they are no hymn either.
pub(super) fn digits_go_on(number: i32, text: &str, snippet: &str) -> Option<Vec<SongQuery>> {
    let spoken = tokenize(text);
    let digit = |token: &Token<'_>| single_digit(token) || token.is_any(ZERO_WORDS);
    if !(1..=9).contains(&number)
        || !spoken.iter().any(single_digit)
        || !spoken
            .iter()
            .all(|token| digit(token) || matches!(token.kind, Kind::Comma | Kind::Stop))
    {
        return None;
    }
    let joined = format!("{number}, {text}");
    let tokens = tokenize(&joined);
    let run = digit_run(&tokens, 0).filter(|&(_, end)| {
        end < tokens.len() && tokens[end..].iter().all(|token| token.kind == Kind::Stop)
    });
    let snippet = snippet.to_owned();
    let found = run.map(|(number, _)| SongQuery::HymnNumber { number, snippet });
    Some(found.into_iter().collect())
}

/// One digit, as in "1" or "one", the way a number is read out a digit at a time.
pub(super) fn single_digit(token: &Token<'_>) -> bool {
    !token.is_any(&ZERO_WORDS[3..]) && digit_value(token, None).is_some()
}

/// The digit at `at` in a number read out a digit at a time, with what follows it to say
/// whether an "oh" is a zero.
pub(super) fn digit_at(tokens: &[Token<'_>], at: usize) -> Option<i32> {
    let next = tokens.get(at + 1 + number_joint(tokens, at + 1));
    digit_value(tokens.get(at)?, next)
}

/// Words for zero when a number is read out a digit at a time, as in "one oh five" or
/// "three nought nine". "oh" and "o" only count with a digit, another zero or the end of
/// the sentence after them, so "hymn 3, oh what a joy" keeps its cry.
const ZERO_WORDS: &[&str] = &["zero", "nought", "naught", "oh", "o"];

/// The value of a digit token, as in "3", "three" or "nought". `next` is the token after
/// it, which says whether an "oh" is a zero.
pub(super) fn digit_value(token: &Token<'_>, next: Option<&Token<'_>>) -> Option<i32> {
    const WORDS: &[&str] = &[
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    ];
    match token.kind {
        // "0244" is a phone number, not a 2.
        Kind::Number(n @ 0..=9) if token.end - token.start == 1 => Some(n),
        Kind::Word(word) => {
            if token.is_any(&ZERO_WORDS[..3]) {
                return Some(0);
            }
            if token.is_any(ZERO_WORDS) {
                let ends = |next: &Token<'_>| next.kind == Kind::Stop || next.is_any(ZERO_WORDS);
                return next
                    .is_none_or(|next| single_digit(next) || ends(next))
                    .then_some(0);
            }
            let at = WORDS.iter().position(|w| w.eq_ignore_ascii_case(word))?;
            i32::try_from(at + 1).ok()
        }
        _ => None,
    }
}

/// How many tokens join two parts of one number at `at`: a comma, or a dash with no space
/// round it, as in "4-1-9" or "two-fifty".
pub(super) fn number_joint(tokens: &[Token<'_>], at: usize) -> usize {
    let Some(token) = tokens.get(at) else {
        return 0;
    };
    let glued = token.kind == Kind::Dash
        && at > 0
        && tokens[at - 1].end == token.start
        && tokens
            .get(at + 1)
            .is_some_and(|next| next.start == token.end);
    usize::from(token.kind == Kind::Comma || glued)
}

/// A number read out a digit at a time: "3, 3, 0", "4-1-9", "one oh five", or "two double
/// five" with a digit said twice. Exactly three digits, the first not zero, or "double"
/// and one digit. Four or more are a phone number or a count, so none.
pub(super) fn digit_run(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let (mut value, mut count, mut end) = (0, 0, start);
    while count <= 3 {
        let at = if count == 0 {
            start
        } else {
            end + number_joint(tokens, end)
        };
        let times = match tokens.get(at) {
            Some(token) if token.is_word("double") => 2,
            Some(token) if token.is_word("triple") => 3,
            _ => 1,
        };
        let at = at + usize::from(times > 1);
        let Some(digit) = digit_at(tokens, at) else {
            break;
        };
        for _ in 0..times {
            value = value * 10 + digit;
        }
        count += times;
        end = at + 1;
    }
    // "Hymn double four." is 44, where "hymn double four" may go on as "double four five".
    let doubled = count == 2 && tokens[start].is_word("double") && end < tokens.len();
    (count == 3 && value >= 100 || doubled && value >= 10).then_some((value, end))
}

/// A hundred said with its tens in digits or after a pause: "4 hundred and 9", "four
/// hundred, eighty two" or "four hundred and... eighty two". After a bare comma the tens
/// have to be ten or more, so "a hundred, two of us" stays a hundred.
pub(super) fn spoken_hundreds(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let said_hundred = |at: usize| tokens.get(at).is_some_and(|token| token.is_word("hundred"));
    let (hundreds, at) = match tokens.get(start)?.kind {
        Kind::Number(n @ 1..=9) if said_hundred(start + 1) => (n * 100, start + 2),
        _ => match consume_number_at(tokens, start)? {
            (value, end) if value % 100 == 0 && said_hundred(end - 1) => (value, end),
            _ => return None,
        },
    };
    let and = tokens.get(at).is_some_and(|token| token.is_word("and"));
    let mut next = at + usize::from(and);
    let mut paused = false;
    while tokens.get(next).is_some_and(|token| {
        token.kind == Kind::Comma && !paused || and && token.kind == Kind::Stop
    }) {
        paused = true;
        next += 1;
    }
    let tail = match tokens.get(next).map(|token| token.kind) {
        Some(Kind::Number(n)) if and && (1..100).contains(&n) => Some((n, next + 1)),
        Some(Kind::Word(_)) => consume_number_at(tokens, next).filter(|&(n, _)| n < 100),
        _ => None,
    };
    // "three hundred and 2 more announcements" counts the 2.
    match tail.filter(|&(_, end)| !counts_after_fix(tokens, end)) {
        Some((tens, end)) if and || tens >= 10 => Some((hundreds + tens, end)),
        _ => Some((hundreds, at)),
    }
}

/// Whether more of a number comes straight after the one read up to `end`, as in "hymn
/// two-forty-forty" or "hymn three, fifteen". What was meant is unclear, so the reading is
/// never trusted. A number that counts something is talk: "hymn 45, one of my favourites".
pub(super) fn number_goes_on(tokens: &[Token<'_>], end: usize) -> bool {
    let joint = number_joint(tokens, end);
    // "Hymn one or two" names neither.
    let or = joint == 0 && tokens.get(end).is_some_and(|token| token.is_word("or"));
    let at = end + joint + usize::from(or);
    let Some(next) = tokens.get(at) else {
        return false;
    };
    let more = match next.kind {
        // "1,000" is one number written with a comma.
        Kind::Number(_) if joint == 1 && next.start == tokens[end].end => return true,
        // Digits after a comma are read by `later_numbers`, and right after it by the caller.
        Kind::Number(_) => or || joint == 1 && tokens[end].kind == Kind::Dash,
        Kind::Word(_) => {
            next.is_number() || digit_at(tokens, at).is_some() || next.is_any(&["double", "triple"])
        }
        _ => false,
    };
    if !more {
        return false;
    }
    let after = hymn_value(tokens, at).map_or(at + 1, |(_, after)| after);
    !counts_after_fix(tokens, after) && !tokens.get(after).is_some_and(|token| token.is_word("of"))
}
