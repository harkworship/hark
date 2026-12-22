//! Spoken fixes: "John 3:16, sorry, 3:17".

use super::address::{chapter_word, ignore_intro, verse_word};
use super::numbers::consume_number_at;
use super::refusals::{
    phrase_at, refusal_closes, refusal_phrase_len, REFUSALS_ANY,
};
use super::room::address_step;
use super::tokens::TokenSlice;
use super::tokens::{pause, said, tokenize, Kind, Token};

/// Words that start a spoken self-correction. The song spotter reads the same list.
pub(crate) const CORRECTION_WORDS: &[&str] = &[
    "sorry",
    "rather",
    "meant",
    "correction",
    "pardon",
    "oops",
    "apologies",
];

/// Corrections said in more than one word. "pardon me" leaves a stray "me"
/// if only "pardon" is read, so these are matched whole.
const CORRECTION_PHRASES: &[&[&str]] = &[
    &["let", "me", "correct", "myself"],
    &["correct", "myself"],
    &["pardon", "me"],
    &["my", "bad"],
    &["my", "apologies"],
    &["make", "that"],
    &["i", "made", "a", "mistake"],
    &["i'm", "wrong"],
    &["i", "am", "wrong"],
    &["excuse", "me"],
    &["forgive", "me"],
    &["my", "mistake"],
    &["i", "beg", "your", "pardon"],
    &["beg", "your", "pardon"],
    &["or", "rather"],
    &["i", "mean"],
    &["i", "meant"],
    &["scratch", "that"],
    &["not", "that", "one"],
    &["wrong", "one"],
];

/// Words said before or between markers: "I'm sorry", "oh, sorry", "uh, my bad".
pub(super) const MARKER_LEADS: &[&str] = &["i'm", "oh", "uh", "um", "er", "ah", "hmm", "na"];

/// Single words that mark a correction only when a number follows them.
const BARE_MARKERS: &[&str] = &["no", "wait", "actually"];

/// Every marker the reader knows, as said aloud, for the grid tests: a marker
/// added to the lists above is tested without touching the tests.
#[cfg(test)]
pub(crate) fn marker_texts() -> Vec<(String, bool)> {
    let named = CORRECTION_WORDS
        .iter()
        .map(|word| ((*word).to_owned(), false));
    let phrases = CORRECTION_PHRASES
        .iter()
        .map(|phrase| (phrase.join(" "), false));
    let bare = BARE_MARKERS.iter().map(|word| ((*word).to_owned(), true));
    named.chain(phrases).chain(bare).collect()
}

/// How many tokens a multi-word correction takes at `index`, or 0. The song
/// spotter matches with this too, so a phrase fixes a hymn as it fixes a verse.
pub(crate) fn correction_phrase_len(tokens: &[Token<'_>], index: usize) -> usize {
    // Numbers, marks and the end have no phrase, so skip the table.
    let Some(Kind::Word(spoken)) = tokens.get(index).map(|token| token.kind) else {
        return 0;
    };
    // This runs at most words, so compare first letters before the whole phrases.
    let initial = spoken
        .bytes()
        .next()
        .map_or(0, |byte| byte.to_ascii_lowercase());
    let plain = CORRECTION_PHRASES
        .iter()
        .chain(REFUSALS_ANY)
        .find(|phrase| phrase[0].as_bytes()[0] == initial && phrase_at(tokens, index, phrase))
        .map_or(0, |phrase| phrase.len());
    if plain > 0 {
        return plain;
    }
    let refusal = refusal_phrase_len(tokens, index);
    if refusal > 0 && refusal_closes(tokens, index + refusal) {
        refusal
    } else {
        0
    }
}

/// When a bare "no", "wait" or "actually" counts as a marker.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Bare {
    /// Never: only the named markers count.
    Never,
    /// When a number, or a chapter or verse word, follows.
    BeforeNumber,
    /// Also when the fragment ends there, so the number is still to come.
    AtEnd,
}

/// Whether a number, or a chapter or verse word, comes after `at`, past pauses
/// and fillers. With `open`, the end of the tokens counts: it may come next.
fn number_comes(tokens: &[Token<'_>], at: usize, open: bool) -> bool {
    let rest = &tokens[at.min(tokens.len())..];
    let Some(found) = rest.iter().position(|token| {
        !pause(token) && !token.is_any(MARKER_LEADS) && !token.is_any(&["it's", "its"])
    }) else {
        return open;
    };
    let token = &rest[found];
    // "no one came" is talk, where "no, one" is a number.
    let one_of_talk = token.is_word("one")
        && rest
            .get(found + 1)
            .is_some_and(|next| matches!(next.kind, Kind::Word(_)) && !next.is_number());
    !one_of_talk && (token.is_number() || chapter_word(token) || verse_word(token))
}

/// The one reader of self-corrections, for verses, hymn numbers and titles. A
/// run of markers starting at `at`: any lead ("I'm", "oh", "uh"), any marker
/// word or phrase, repeats ("sorry sorry") and the commas, stops, dashes and
/// colons around them. Gives the tokens it takes, trailing pauses included, or
/// 0. "No", "wait" and "actually" count only before a number. It reads left to
/// right once, so a long run of markers costs one pass.
pub(crate) fn marker_run(tokens: &[Token<'_>], at: usize) -> usize {
    marker_run_with(tokens, at, Bare::BeforeNumber)
}

pub(crate) fn marker_run_with(tokens: &[Token<'_>], at: usize, bare: Bare) -> usize {
    let mut index = at;
    let mut taken = 0;
    let mut addressed = false;
    while let Some(token) = tokens.get(index) {
        let phrase = correction_phrase_len(tokens, index);
        let step = if phrase > 0 {
            taken = index + phrase - at;
            phrase
        } else if token.is_any(CORRECTION_WORDS)
            || bare != Bare::Never
                && token.is_any(BARE_MARKERS)
                && number_comes(tokens, index + 1, bare == Bare::AtEnd)
        {
            taken = index + 1 - at;
            1
        } else if pause(token) {
            // Pauses after a marker belong to it.
            if taken > 0 && index == at + taken {
                taken += 1;
            }
            1
        } else if token.is_any(MARKER_LEADS) || said(token, "i'm") {
            // "oh" and "uh" after a marker belong to it.
            if taken > 0 && index == at + taken {
                taken += 1;
            }
            1
        } else if token.is_any(&["i", "no", "so"]) || token.is_word("am") {
            // "I am sorry", "no, sorry": only part of a run if a marker follows.
            1
        } else if let step @ 1.. = address_step(
            tokens,
            index,
            taken > 0 && index == at + taken && !addressed,
        ) {
            // "sorry church, 63" speaks to the room, then says the fix.
            addressed = true;
            taken += step;
            step
        } else {
            break;
        };
        index += step;
    }
    taken
}

/// How many tokens a spoken self-correction takes at `index`, or 0. "mean"
/// alone is not one ("what does it mean"), and "no" needs a comma or "wait".
/// A comma and "it's" after it belong to it: "my bad, it's 3:17".
pub(crate) fn correction_len(tokens: &[Token<'_>], index: usize) -> usize {
    let token = &tokens[index];
    let i_mean = token.is_word("mean") && index > 0 && tokens[index - 1].is_word("i");
    let run = marker_run(tokens, index);
    let words = if run > 0 {
        run
    } else if i_mean {
        1
    } else if token.is_word("nah") && tokens.get(index + 1).is_some_and(|n| n.kind == Kind::Comma) {
        // "Nah, 3:18" says no as "no," does.
        1
    } else if token.is_word("no") {
        // "no. Not 3:16", "no - not 3:16", "no... not 3:16": a stop or a dash is a pause too,
        // when "not", "wait" or a number follows it.
        let rest = &tokens[index + 1..];
        let paused = rest.iter().take_while(|token| ignore_intro(token)).count();
        match rest.get(paused) {
            _ if rest.first().is_some_and(|next| next.kind == Kind::Comma) => {
                1 + 2 * usize::from(rest.get(1).is_some_and(|word| word.is_word("wait")))
            }
            Some(next) if paused == 0 && next.is_any(&["wait", "no"]) => 2,
            Some(next)
                if paused > 0
                    && (next.is_any(&["not", "wait"])
                        || next.is_number()
                        || chapter_word(next)
                        || verse_word(next)) =>
            {
                1 + paused
            }
            _ => 0,
        }
    } else {
        0
    };
    if words == 0 {
        return 0;
    }
    let mut next = index + words;
    if tokens
        .get(next)
        .is_some_and(|token| token.kind == Kind::Comma)
    {
        next += 1;
    }
    // "No, no, not 3:16": a repeated "no" is part of the same correction.
    let mut words = words;
    while tokens.get(next).is_some_and(|word| word.is_word("no"))
        && tokens
            .get(next + 1)
            .is_some_and(|word| word.kind == Kind::Comma)
    {
        next += 2;
        words = next - index;
    }
    match tokens.get(next) {
        Some(word) if said(word, "it's") || word.is_word("its") => next + 1 - index,
        Some(word)
            if word.is_word("it") && tokens.get(next + 1).is_some_and(|is| is.is_word("is")) =>
        {
            next + 2 - index
        }
        _ => words,
    }
}

/// What follows a correction that opens the fragment ("sorry", "I mean",
/// "no wait", "and no,"), or `None` when the fragment doesn't open with one. The rest
/// can be empty, as when "sorry" is a fragment of its own.
pub(crate) fn after_correction<'a, 'text>(
    tokens: &'a [Token<'text>],
) -> Option<&'a [Token<'text>]> {
    let lead = tokens
        .iter()
        .take_while(|token| ignore_intro(token) || token.is_any(&["oh", "and", "but"]))
        .count();
    if lead >= tokens.len() {
        return None;
    }
    let words = correction_len(tokens, lead);
    (words > 0).then(|| tokens[lead + words..].trim_start_matches(ignore_intro))
}

/// Whether what follows the last number of `tokens` ends on a correction or refusal, so
/// the next fragment may still fix it: "John 3:16, not that one, sorry,".
pub(crate) fn ends_on_marker_after_number(tokens: &[Token<'_>]) -> bool {
    // Only a comma leaves it open: "not today" ends its clause, so what follows is a new order.
    let open = tokens.last().is_some_and(|token| token.kind == Kind::Comma);
    let last = tokens.iter().rposition(Token::is_number);
    open && last.is_some_and(|last| ends_on_marker(&tokens[last + 1..], 0))
}

/// Whether a correction word is the last thing said, so its fix is still to come.
pub(crate) fn ends_on_correction(text: &str) -> bool {
    ends_on_marker(&tokenize(text), 1)
}

/// [`ends_on_correction`] for tokens, reading from index `from`: a whole text starts at 1,
/// since a marker with nothing before it fixes nothing, a tail after an item at 0.
pub(super) fn ends_on_marker(tokens: &[Token<'_>], from: usize) -> bool {
    // "Hymn 45, sorry, hymn" still waits for the number, so a last hymn word is not read.
    let label = tokens
        .last()
        .is_some_and(|token| token.is_any(&["hymn", "number"]));
    let tokens = &tokens[..tokens.len() - usize::from(label)];
    // The longest run before the end is a few markers, so look only that far back.
    (tokens.len().saturating_sub(8).max(from)..tokens.len())
        .any(|at| marker_run_with(tokens, at, Bare::AtEnd) + at >= tokens.len())
}

/// The one number a fragment ends on when said as a fix ("sorry, 8"): the next
/// fragment may go on with it ("38"), so it is held like a trailing comma.
pub(crate) fn ends_on_fixed_number(tokens: &[Token<'_>]) -> Option<i32> {
    let (at, len) = (0..tokens.len())
        .rev()
        .map(|at| (at, correction_len(tokens, at)))
        .find(|&(_, len)| len > 0)?;
    fix_number(&tokens[at + len..])
}

/// The number a fragment is made of after a correction word: "8" or "um, 8".
pub(crate) fn fix_number(tokens: &[Token<'_>]) -> Option<i32> {
    let rest = tokens.trim_start_matches(ignore_intro);
    // "I mean" / "it is 17": the fix may open with "it is" or "it's".
    let skip = match rest {
        [it, is, ..] if it.is_word("it") && is.is_word("is") => 2,
        [it, ..] if said(it, "it's") || it.is_word("its") => 1,
        _ => 0,
    };
    only_number(&rest[skip..])
}

/// The number a fragment is made of, pauses aside: "38" or "um, 38".
pub(crate) fn only_number(tokens: &[Token<'_>]) -> Option<i32> {
    let rest = tokens.trim_start_matches(pause);
    let (number, end) = consume_number_at(rest, 0)?;
    rest[end..].iter().all(pause).then_some(number)
}
