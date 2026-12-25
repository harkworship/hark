//! Two ways speech to text writes a hymn call down wrong. What each gives is a guess, so it
//! is only ever a card.

use super::digits::{digit_value, single_digit};
use crate::direct::parser::{among as is_any, tokenize, Kind, Token};

/// A fragment as it was most likely said.
#[derive(Debug, PartialEq)]
pub(super) struct Guess {
    pub text: String,
    /// The number an "or" stood in for the zero of: 107 for "one or seven".
    pub number: Option<i32>,
    /// Whether a hymn word was put in for "here", which leaves the whole call in doubt.
    pub hymn: bool,
}

/// `text` with "one or seven" as "one oh seven" and "our opening here is number 107" as "our
/// opening hymn is number 107", or `None` when it has neither.
pub(super) fn guess(text: &str) -> Option<Guess> {
    let has = |word: &[u8]| text.as_bytes().windows(word.len()).any(|run| run.eq_ignore_ascii_case(word));
    if !has(b" or ") && !has(b"ing he") {
        return None;
    }
    let tokens = tokenize(text);
    let zero = zero_as_or(&tokens);
    let hymn = hymn_as_here(&tokens);
    if zero.is_none() && hymn.is_none() {
        return None;
    }
    let mut said = text.to_owned();
    let mut put = |at: usize, word: &str| said.replace_range(tokens[at].start..tokens[at].end, word);
    // The later one first, so the byte places of the earlier one still hold.
    match (hymn, zero) {
        (Some(hymn), Some((zero, _))) if hymn > zero => {
            put(hymn, "hymn");
            put(zero, "oh");
        }
        (hymn, zero) => {
            if let Some((zero, _)) = zero {
                put(zero, "oh");
            }
            if let Some(hymn) = hymn {
                put(hymn, "hymn");
            }
        }
    }
    Some(Guess { text: said, number: zero.map(|(_, number)| number), hymn: hymn.is_some() })
}

/// The "or" between two digits that are not next to each other, and the number they make with
/// a zero there. "One or two" and "five or four" are a real choice.
fn zero_as_or(tokens: &[Token<'_>]) -> Option<(usize, i32)> {
    let digit = |at: usize| tokens.get(at).filter(|token| single_digit(token)).and_then(|token| digit_value(token, None));
    (1..tokens.len()).filter(|&at| tokens[at].is_word("or")).find_map(|at| {
        let (first, last) = (digit(at - 1).filter(|&n| n > 0)?, digit(at + 1)?);
        // "Forty one or seven", "one or seven hundred" and "one or five or six" are more numbers.
        let alone = !(at > 1 && tokens[at - 2].is_number())
            && tokens.get(at + 2).is_none_or(|next| !next.is_number() && !next.is_any(&["hundred", "thousand", "or"]));
        (alone && first.abs_diff(last) != 1).then_some((at, first * 100 + last))
    })
}

/// The "here" that stands for "hymn" in "our opening here is number 107" or "the closing here
/// from", which ends the fragment or goes straight on to a number.
fn hymn_as_here(tokens: &[Token<'_>]) -> Option<usize> {
    let at = (2..tokens.len()).find(|&at| {
        tokens[at].is_any(&["here", "hear", "hen", "hem"])
            && tokens[at - 1].is_any(&["opening", "closing"])
            && tokens[at - 2].is_any(&["our", "the", "my"])
    })?;
    let links = tokens[at + 1..]
        .iter()
        .take(4)
        .take_while(|token| token.is_any(&["is", "will", "be", "taken", "comes", "coming", "from"]))
        .count();
    let after = at + 1 + links;
    let from = links > 0 && tokens[after - 1].is_word("from");
    // "The opening here is number one priority" goes on past its number.
    let part = |token: &&Token<'_>| token.is_number() || token.is_any(&["number", "hundred", "and", "or", "oh", "o", "zero"]);
    let number = tokens[after..].iter().take_while(part).count();
    let ends = tokens.get(after + number).is_none_or(|next| matches!(next.kind, Kind::Stop | Kind::Comma));
    (ends && (number > 0 || from)).then_some(at)
}

/// Whether `text` names a hymn or song itself, so it is no answer to a guess.
pub(super) fn names_a_hymn(text: &str) -> bool {
    text.split(|ch: char| !ch.is_alphanumeric())
        .any(|word| is_any(word, &["hymn", "hymns", "hymnal", "hymnals", "song", "sing", "singing"]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_zero_heard_as_or_is_put_back() {
        let read = |text: &str| guess(text).map(|guess| (guess.text, guess.number));
        assert_eq!(read("Hymn number one or seven."), Some(("Hymn number one oh seven.".into(), Some(107))));
        assert_eq!(read("Hymn 2 or 5"), Some(("Hymn 2 oh 5".into(), Some(205))));
        for choice in [
            "Hymn one or two.",
            "Hymn five or four.",
            "Hymn 45 or 46.",
            "Hymn forty one or seven.",
            "one or seven hundred of them",
            "one or five or six people",
            "this or that",
        ] {
            assert_eq!(read(choice), None, "{choice}");
        }
    }

    #[test]
    fn a_hymn_heard_as_here_is_put_back_before_a_number() {
        let read = |text: &str| guess(text).map(|guess| guess.text);
        assert_eq!(read("Our opening here is number 107.").as_deref(), Some("Our opening hymn is number 107."));
        assert_eq!(read("I'm taking our opening here from").as_deref(), Some("I'm taking our opening hymn from"));
        assert_eq!(read("Our closing here is one or seven.").as_deref(), Some("Our closing hymn is one oh seven."));
        for talk in [
            "The opening here is wide enough.",
            "We are opening here from 9 to 5.",
            "What a lovely opening here.",
            "The opening here is number one priority.",
            "Our opening hearts from",
        ] {
            assert_eq!(read(talk), None, "{talk}");
        }
    }
}
