//! Spoken fixes: "John 3:16, sorry, 3:17".

use super::address::{address, chapter_word, ignore_intro, verse_word, Address, Talk};
use super::not_verses::{bare_pair, quantity_word, reads_as_time, unused_second, ITS};
use super::numbers::consume_number_at;
use super::ranges::bare_verse;
use super::refusals::{
    cancels, denies_verse, phrase_at, refusal_closes, refusal_head, refusal_phrase_len, set_aside,
    talk_before_refusal, REFUSALS_ANY,
};
use super::room::address_step;
use super::tokens::TokenSlice;
use super::tokens::{is_filler, pause, said, tokenize, Kind, Token};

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

/// `address` with any spoken fix after it applied, and whether a fix was said
/// that could not be read as one. That is a reason to doubt the address.
// One pass over the fixes, kept together so the doubt rules read in order.
#[allow(clippy::too_many_lines)]
pub(super) fn corrected(
    tokens: &[Token<'_>],
    named: Address,
    search_from: usize,
    (grouped, last): (bool, bool),
) -> (Address, bool) {
    let mut doubt = false;
    // Whether a correction already gave the address a fix.
    let mut fixed = false;
    let mut chapter = match named {
        Address::Chapter { number, .. } => Some(number),
        Address::Verse { chapter, .. } => chapter,
        Address::Book => None,
    };
    let mut result = named;
    let limit = tokens.len().min(search_from.saturating_add(8));
    let mut index = search_from;
    // Where the last thing said about this address ended.
    let mut end_at = search_from;
    while index < limit {
        // A correction doesn't reach across sentences, unless the next
        // sentence opens with one: "John 3:16. Sorry, 3:17." Setting the same verse aside
        // opens one too: "John 3:16. Not 3:16. 3:18" and Pidgin "No be 3:16. Na 3:18".
        if tokens[index].kind == Kind::Stop {
            let next = index + 1;
            let opens = next < tokens.len()
                && (correction_len(tokens, next) > 0
                    || (tokens[next].is_word("i")
                        && tokens
                            .get(next + 1)
                            .is_some_and(|word| word.is_word("mean")))
                    || denies_verse(&tokens[next..], &result, (chapter, grouped)) > 0);
            if !opens {
                break;
            }
            index = next;
            continue;
        }
        let words = correction_len(tokens, index);
        // "what I do thou knowest not now" is a quote: a "not now" that follows other talk is no
        // refusal of the item.
        let talk = words > 0 && talk_before_refusal(tokens, search_from, index);
        let words = if talk { 0 } else { words };
        // "John 3:16, not 3:16. 3:17": setting the same verse aside is a correction as well.
        let denied = if words == 0 {
            denies_verse(&tokens[index..], &result, (chapter, grouped))
        } else {
            0
        };
        if words == 0 && denied == 0 {
            index += 1;
            continue;
        }
        let cancelled = cancels(tokens, index, words);
        let from = index + words;
        index = from + denied;
        end_at = index;
        let mut suffix = tokens[from..].trim_start_matches(ignore_intro);
        // "no, not 3:16" takes a verse back, then says the right one. The verse said after "not"
        // or Pidgin "no be" is turned down whatever it is, so what is left of the first address
        // is a card unless the right one follows.
        let head = refusal_head(suffix);
        let set = (head > 0)
            .then(|| set_aside(&suffix[head..], grouped))
            .flatten();
        let refused = set.is_some();
        if let Some((said, gone, after)) = set {
            let after = head + after;
            let same = matches!(result, Address::Verse { first, .. } if first == gone);
            let tail = &suffix[after..];
            // "no, not 3:17 but 3:18" and "no, not 3:16 but rather 3:18" turn the wrong one
            // down and say the right one, as Pidgin "no be 3:16, na 3:18" does.
            let tail = tail.trim_start_matches(|t: &Token<'_>| pause(t));
            let right = tail
                .split_first()
                .filter(|(but, _)| but.is_any(&["but", "na"]))
                .map(|(_, right)| {
                    let right = right.trim_start_matches(ignore_intro);
                    let right = right.strip_prefix_word("rather").unwrap_or(right);
                    right.trim_start_matches(ignore_intro)
                });
            if let Some(right) = right {
                suffix = right;
            } else if same && said.is_none_or(|said| Some(said) == chapter) {
                // "no, not 3:16, 3:17" takes the verse back, then says the right one.
                suffix = tail.trim_start_matches(ignore_intro);
            }
        }
        let offset = tokens.len() - suffix.len();
        let read = address(suffix, grouped);
        let mut replaced_end = read.as_ref().map(|(_, after)| offset + after);
        let mut replacement = read.map(|(parsed, _)| parsed);
        // "John 3:16, sorry, 17" says only the verse.
        if matches!(result, Address::Verse { .. })
            && !suffix.first().is_some_and(chapter_word)
            && matches!(replacement, None | Some(Address::Chapter { .. }))
        {
            let bare = bare_verse(suffix, false);
            if bare.is_some() {
                replaced_end = consume_number_at(suffix, 0).map(|(_, after)| offset + after);
            }
            replacement = bare.or(replacement);
        }
        // "I mean 4, 5" and "I mean 10:30 is when we meet" are a count and a time, not a fix.
        if let Some(Address::Verse {
            chapter: Some(said),
            ..
        }) = replacement
        {
            let after = replaced_end.map_or(0, |end| end - offset);
            let stray = |token: &Token<'_>| {
                matches!(token.kind, Kind::Word(_))
                    && !token.is_any(&["and", "to", "through", "thru", "till", "until"])
            };
            let split = suffix.get(1).is_some_and(|token| token.kind == Kind::Comma)
                && suffix.get(2).is_some_and(Token::is_number);
            if suffix.first().is_some_and(Token::is_number)
                && Some(said) != chapter
                && (split || suffix.get(after).is_some_and(stray))
            {
                replacement = None;
            }
        }
        // "sorry, it's 11 30" says a time, not a chapter and verse: after
        // "it's" a bare pair of numbers can't move the chapter. "I mean 4 16"
        // is a plain correction and still can.
        let before = &tokens[..index];
        let its = match before {
            [.., it, is] if it.is_word("it") && is.is_word("is") => true,
            [.., its] => its.is_any(ITS),
            [] => false,
        };
        // A time said after a fix is no verse: "it's 11 30", "12:15", "3 30 already".
        let pair = reads_as_time(suffix, its, chapter);
        if pair {
            replacement = None;
        } else if let (
            Some(Address::Verse {
                chapter: Some(said),
                ..
            }),
            Some(now),
        ) = (replacement, chapter)
        {
            if its && said != now && bare_pair(suffix) {
                replacement = None;
            }
        }
        // A fix that names nothing readable leaves the first address a guess.
        // "John 3:16, my bad" alone changes nothing, and a time or a count is
        // a remark about something else, so the verse stands.
        let counts = consume_number_at(suffix, 0)
            .is_some_and(|(_, end)| suffix.get(end).is_some_and(quantity_word));
        let numbered = suffix.first().is_some_and(Token::is_number);
        // Words that end the text after a correction and fix nothing ("I mean the one before
        // it", "I mean 3 people came") say the verse was not the one meant. "no, not one" is the
        // quote in Romans 3:10, "it's 9 30, we must close" is a remark, and "sorry about that"
        // after a fix is an apology. A book after them is read on its own.
        let quote = matches!(suffix, [not, one, ..] if not.is_word("not") && one.is_word("one"));
        // "sorry, my phone" is an apology and "no, no, that is right" keeps the verse, so only
        // "I mean" or a word that calls the verse wrong says it was not the one meant.
        let meant = tokens[from - words..from].iter().any(|t| t.is_word("mean"))
            || suffix
                .iter()
                .any(|t| t.is_word("wrong") || t.is_word("incorrect"))
            || suffix
                .windows(2)
                .any(|pair| pair[0].is_word("not") && pair[1].is_word("it"));
        let said_more = last
            && meant
            && !(fixed || quote || its)
            && suffix
                .iter()
                .take_while(|token| token.kind != Kind::Stop)
                .any(|token| matches!(token.kind, Kind::Word(word) if !is_filler(word)));
        fixed |= replacement.is_some();
        // A call off with nothing in its place doubts the verse whatever follows it: the "it is"
        // read after a fix ("sorry, it's 3:17") is talk after "forget it, it is not important".
        doubt |= replacement.is_none()
            && (refused || said_more || cancelled || !pair && !its && !counts && numbered);
        if replacement.is_some() {
            end_at = replaced_end.unwrap_or(end_at);
        } else if pair || its || counts {
            // A time or a count is the explanation for what follows.
            end_at = tokens.len();
        }
        match replacement {
            Some(Address::Verse {
                chapter: replacement,
                first,
                end,
                also,
            }) => {
                chapter = replacement.or(chapter);
                result = Address::Verse {
                    chapter,
                    first,
                    end,
                    also,
                };
            }
            Some(Address::Chapter { number, .. }) if suffix.first().is_some_and(chapter_word) => {
                chapter = Some(number);
                result = match result {
                    Address::Verse {
                        first, end, also, ..
                    } => Address::Verse {
                        chapter,
                        first,
                        end,
                        also,
                    },
                    _ => Address::Chapter {
                        number,
                        awaiting_verse: false,
                        at_end: true,
                        paused: true,
                        talk: Talk::No,
                    },
                };
            }
            _ => {}
        }
    }
    // A verse that something else follows and nothing explains is a guess.
    if let Address::Verse {
        chapter,
        first,
        end,
        also,
    } = result
    {
        doubt |= unused_second(
            tokens,
            end_at,
            grouped,
            (chapter, first, end.unwrap_or(first)),
            also,
        );
    }
    (result, doubt)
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
