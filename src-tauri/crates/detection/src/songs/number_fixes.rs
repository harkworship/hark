//! A hymn number said wrong and put right: "hymn 45, sorry, 54", "not 45 but 46".

use super::counts::counts_after_fix;
use super::numbers::{hymn_number_at, hymn_value, open_number, read_pending_number};
use super::SongQuery;
use crate::direct::parser::{
    leads_refusal, marker_run, marker_run_with, refusal_head, tokenize, Bare, Kind, Token,
    ADDRESS_WORDS,
};

/// Words that put a second guess after a number, as in "5, maybe 6".
pub(super) const HEDGES: &[&str] = &["maybe", "or", "perhaps", "even", "to", "and"];

/// How many corrections in a row are followed, so repeated input stays linear.
pub(super) const MAX_FIXES: usize = 3;

/// A hymn number in the next fragment that corrects the one just sent, as in
/// "sorry, 254".
/// The number that stands alone after a correction, with "hymn" or "it's" before it.
pub(super) fn number_after_fix(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    fix_number(tokens, text).map(|(number, _)| number)
}

/// `number_after_fix` with the token its number ends at.
fn fix_number(tokens: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let lead = fix_lead(tokens);
    let rest = &tokens[lead..];
    if let Some((_, right)) = refused_fix(rest, text) {
        return right.map(|(number, end)| (number, lead + end));
    }
    plain_fix(rest, text).map(|(number, end)| (number, lead + end))
}

/// The number said alone at the start of `rest`, with the token it ends at.
fn plain_fix(rest: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    // "sorry, 3 of you came late" and "no, 2 more songs" count something.
    let (_, end) = hymn_number_at(rest, text)?;
    if counts_after_fix(rest, end) {
        return None;
    }
    Some((read_pending_number(rest, text)?, end))
}

/// What a fragment puts in the place of the hymn `was` it refuses ("no, not 45").
pub(super) enum Refusal {
    /// It does not refuse that hymn.
    No,
    /// It refuses the hymn and names no other.
    Alone,
    Instead(i32),
}

pub(super) fn refusal_of(
    tokens: &[Token<'_>],
    text: &str,
    was: Option<i32>,
    waiting: bool,
) -> Refusal {
    let named = marker_run_with(tokens, 0, Bare::Never);
    let at = if named > 0 {
        named
    } else {
        usize::from(waiting) * fix_lead(tokens)
    };
    let at = at + fix_lead(&tokens[at..]);
    let at = at + refusal_lead(&tokens[at..]);
    match refused_fix(&tokens[at..], text) {
        Some((said, right)) if Some(said) == was => {
            right.map_or(Refusal::Alone, |(number, _)| Refusal::Instead(number))
        }
        _ => Refusal::No,
    }
}

/// How many leading tokens of a fix are only a lead-in: commas, "it's", "hymn", "sorry".
fn fix_lead(tokens: &[Token<'_>]) -> usize {
    tokens
        .iter()
        .take(4)
        .take_while(|token| {
            token.kind == Kind::Comma
                || token.is_any(&["it's", "it’s", "it", "is", "hymn", "number"])
                || token.is_any(ADDRESS_WORDS)
        })
        .count()
}

/// How many tokens before a "not" only lead into the refusal: commas, "no", "wait".
pub(super) fn refusal_lead(tokens: &[Token<'_>]) -> usize {
    tokens
        .iter()
        .enumerate()
        .take_while(|&(at, token)| {
            token.kind == Kind::Comma || leads_refusal(token, tokens.get(at + 1))
        })
        .count()
}

/// "not 45 but 46" or Pidgin "no be 45, na 46": the number refused, and the one said in its
/// place with where it ends, if any. A refused hymn is never sent, whatever follows.
pub(super) fn refused_fix(tokens: &[Token<'_>], text: &str) -> Option<(i32, Option<(i32, usize)>)> {
    let head = refusal_head(tokens);
    if head == 0 {
        return None;
    }
    let (refused, end) = hymn_value(&tokens[head..], 0)?;
    let from = head + end;
    let skip = tokens[from..]
        .iter()
        .take_while(|token| token.kind == Kind::Comma || token.is_any(&["but", "na", "rather"]))
        .count();
    let from = from + skip;
    let from = from + fix_lead(&tokens[from..]);
    let right = plain_fix(&tokens[from..], text);
    Some((refused, right.map(|(number, end)| (number, from + end))))
}

/// A fragment that says nothing but a correction: "sorry", "no," or "I mean". A last "hymn"
/// still waits for its number, and after a correction already heard it is the whole fragment.
pub(super) fn only_a_correction(tokens: &[Token<'_>], waiting: bool) -> bool {
    let label = tokens
        .last()
        .is_some_and(|token| token.is_any(&["hymn", "number"]));
    let tokens = &tokens[..tokens.len() - usize::from(label)];
    let end = tokens
        .iter()
        .rposition(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
        .map_or(0, |last| last + 1);
    if end == 0 {
        return label && waiting;
    }
    marker_run_with(tokens, 0, Bare::AtEnd) >= tokens.len() || end == 1 && tokens[0].is_word("no")
}

pub(super) fn correction_number(text: &str) -> Option<i32> {
    let tokens = tokenize(text);
    // Only runs just after a hymn number, so "no, 63" or "no wait, 63" is a fix there,
    // though a bare "no" could open any answer elsewhere.
    let named = marker_run_with(&tokens, 0, Bare::Never);
    let said = if named > 0 {
        named
    } else if tokens.first().is_some_and(|token| token.is_word("no"))
        && tokens
            .get(1)
            .is_some_and(|next| next.is_word("wait") || next.kind == Kind::Comma)
    {
        2
    } else {
        return None;
    };
    number_after_fix(&tokens[said..], text)
}

/// The first number a correction in the same fragment replaces with `fix`, as the token it
/// starts at, and whether `fix` has fewer digits ("hymn 245, sorry, 25").
pub(super) fn fixed_number(tokens: &[Token<'_>], fix: i32) -> Option<(usize, bool)> {
    let digits = |number: i32| number.to_string().len();
    let marked = |&at: &usize| tokens[at - 1].is_number() && marker_run(tokens, at) > 0;
    (1..tokens.len()).filter(marked).find_map(|at| {
        let first = |start: &usize| hymn_value(tokens, *start).is_some_and(|(_, end)| end == at);
        let start = (at.saturating_sub(5)..at).find(first)?;
        Some((start, digits(hymn_value(tokens, start)?.0) > digits(fix)))
    })
}

/// A corrected number. One that ends the fragment and could still grow ("sorry, 2"
/// then "7") is a card, since the fix may be cut. So is one with fewer digits than
/// the number it fixes ("hymn 245", "sorry, 25"), which 254 may be cut short of.
pub(super) fn fixed_query(number: i32, was: Option<i32>, text: &str, snippet: String) -> SongQuery {
    let digits = |number: i32| number.to_string().len();
    if was.is_some_and(|was| digits(was) > digits(number)) || open_number(number, text).is_some() {
        SongQuery::HymnCard { number, snippet }
    } else {
        SongQuery::HymnNumber { number, snippet }
    }
}

/// Where the hymn number is in "not this one, 73", which takes the held call back and names
/// the right one. The number comes straight after the comma, as a digit or number word other
/// than "one", and ends the clause: "number 3 now" and "73 people came" name nothing.
pub(super) fn not_this_one_then(tokens: &[Token<'_>]) -> Option<usize> {
    let [not, this, one, comma, ..] = tokens else {
        return None;
    };
    let at = 4 + usize::from(
        tokens
            .get(4)
            .is_some_and(|word| word.is_any(&["hymn", "number"])),
    );
    // A lone 1 or "one" is "the one", not a hymn.
    let (_, end) = hymn_value(tokens, at).filter(|&(number, _)| number != 1)?;
    let closed = tokens[end..].iter().all(|token| {
        matches!(token.kind, Kind::Stop | Kind::Comma)
            || token.is_any(&["please"])
            || token.is_any(ADDRESS_WORDS)
    });
    let points = not.is_word("not") && this.is_any(&["this", "that"]) && one.is_word("one");
    (points && comma.kind == Kind::Comma && closed).then_some(at)
}

/// Where "not 72," ends at the start of `tail`, when it takes back the hymn `number`.
pub(super) fn retracts(tail: &[Token<'_>], number: i32) -> Option<usize> {
    let skip = |from: usize| {
        let said = tail[from..].iter();
        from + said
            .take_while(|t| t.kind == Kind::Comma || t.is_word("number"))
            .count()
    };
    let at = skip(0);
    if !tail.get(at)?.is_word("not") {
        return None;
    }
    let (said, after) = hymn_value(tail, at + 1)?;
    (said == number).then(|| skip(after))
}
