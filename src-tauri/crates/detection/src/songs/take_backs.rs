//! Second thoughts that call a song off: "maybe not", "never mind", "on second thought".

use super::numbers::hymn_value;
use super::words::FILLER;
use crate::direct::parser::{
    announces_later, clause, clause_words, later_other_talk, lowered, negated_clause,
    negates_after, opens_after_event, opens_deferred, parse_spoken_number, puts_off,
    take_back_phrase_len, timed, tokenize, Kind, PutOff, Token, ADDRESS_WORDS,
};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::{first_sentence, last_sentence};

/// Whether the words round a hymn number are no call to sing it: a negation that governs it,
/// or talk about another service. A plain call is still one after past talk. Every hold reads
/// its release through this, with the number's lead and what followed it joined as one
/// sentence, so a split call is read as the whole one is.
pub(super) fn refuses(before: &str, after: &str) -> bool {
    let (called, negated) = call_to_sing(before, after);
    negated || !called && points_back(before, after, called)
}

/// Whether the clause before a hymn number is a plain call to sing, and whether a negation
/// cancels it. `before` has the open sentence of the fragments before it in front, so a call
/// split at a pause reads as it would whole. Any negation in the clause cancels, since a
/// window of words let "I don't think the choir will sing hymn 72" through. Only "let's" or
/// "let us" right before the number wins over one ("Don't be shy let's sing hymn 72"). "I
/// can't wait to sing hymn 72" is a card too: a card is a one-press miss, a wrong queue is
/// not. `after` is the words after the number: "Hymn 72 won't be sung" is no call.
pub(super) fn call_to_sing(before: &str, after: &str) -> (bool, bool) {
    const CALLS: [&[&str]; 5] = [
        &["let's"],
        &["let", "us"],
        &["we", "will"],
        &["we'll"],
        &["we", "shall"],
    ];
    let lowered = lowered(before);
    // A comma after an earlier number ends its clause: "not hymn ten, it's hymn eleven".
    let done = lowered.rmatch_indices(',').find(|&(at, _)| {
        let word = lowered[..at].rsplit(' ').next().unwrap_or_default();
        lowered[..at].contains("hymn") && parse_spoken_number(word).is_some()
            || word.ends_with(|ch: char| ch.is_ascii_digit())
    });
    let clause = clause(&lowered[done.map_or(0, |(at, _)| at + 1)..]);
    let words = clause_words(clause);
    // The last whole word: "closing" and "singers" are no part of a call to sing, and
    // only "hymn" or "number" may sit between it and the number.
    let sing = words
        .iter()
        .rposition(|&word| word == "sing" || word == "singing");
    let sing = sing.filter(|&at| words[at] == "sing");
    let sing = sing.filter(|&at| {
        words[at + 1..]
            .iter()
            .all(|w| matches!(*w, "hymn" | "number"))
    });
    let mut lead = sing.map_or(&words[..0], |at| &words[..at]);
    // "let's all sing" and "let us all stand and sing" are calls too.
    for skipped in [&["stand", "and"][..], &["all"]] {
        lead = lead.strip_suffix(skipped).unwrap_or(lead);
    }
    let call = CALLS.iter().find(|call| lead.ends_with(call));
    let negated = opens_deferred(&lowered)
        || opens_after_event(&lowered)
        || negated_clause(clause, false)
        || announces_later(&lowered);
    // "we will learn hymn 210" is practice, no call to sing it in this service.
    let rehearsal = words
        .iter()
        .rposition(|word| matches!(*word, "learn" | "practise" | "practice" | "rehearse"));
    // A hymn is learned in the service, so "learn" needs a practice or a time around it.
    let ahead = format!(
        "{} {}",
        last_sentence(&lowered),
        first_sentence(&after.to_lowercase())
    );
    let sentence = clause_words(&ahead);
    let practice = sentence.iter().any(|word| {
        matches!(
            *word,
            "practice" | "practise" | "rehearsal" | "rehearsals" | "rehearse"
        )
    });
    let rehearsing = rehearsal.is_some_and(|at| {
        (practice || timed(&sentence))
            && CALLS.iter().any(|call| words[..at].ends_with(call))
            && words[at + 1..]
                .iter()
                .all(|word| matches!(*word, "hymn" | "number"))
    });
    (
        call.is_some() && !negated,
        negated || rehearsing || negates_after(after),
    )
}

/// Second thoughts and deferrals only a song takes back. The plain refusals ("actually no",
/// "maybe not", "never mind") live in the parser's list, which verses honour too. A bare "maybe"
/// or "I think" after a verse is often an aside, and "later" there is read as a deferral, so
/// these stay here. A new one is tested by the grid in the tests.
const TAKE_BACKS: &[&[&str]] = &[
    &["maybe", "later"],
    &["perhaps", "later"],
    &["maybe"],
    &["perhaps"],
    &["later"],
    &["i", "think"],
    &["if", "time", "permits"],
    &["if", "we", "have", "time"],
    &["if", "there's", "time"],
];

/// The words a take-back or switch can open with, to skip the phrase search
/// on every other word.
pub(super) const HEDGE_FIRST: &[&str] = &[
    "maybe", "perhaps", "nope", "later", "or", "actually", "i", "if", "after", "not", "but", "on",
];

/// "Or maybe" and "on second thought" open another song.
pub(super) const SWITCHES: &[&[&str]] = &[
    &["on", "second", "thought"],
    &["or", "maybe"],
    &["or", "perhaps"],
];

/// What can trail a take-back without naming a song: "maybe not now, later".
pub(super) const HEDGE_TAIL: &[&str] = &["now", "today", "later", "then", "yet", "though"];

/// Every take-back as said aloud, plus the bare "no", for the grid tests.
#[cfg(test)]
pub(super) fn hedge_texts() -> Vec<String> {
    let mut all: Vec<String> = TAKE_BACKS.iter().map(|phrase| phrase.join(" ")).collect();
    all.extend(crate::direct::parser::refusal_texts());
    all.extend(["no".to_owned(), "on second thought".to_owned()]);
    all
}

/// The longest phrase that `tokens` opens with, so "not just now" wins over "not".
pub(super) fn phrase_len(tokens: &[Token<'_>], phrases: &[&[&str]]) -> usize {
    phrases
        .iter()
        .filter(|phrase| {
            tokens.get(..phrase.len()).is_some_and(|run| {
                run.iter()
                    .zip(phrase.iter())
                    .all(|(t, word)| t.is_word(word))
            })
        })
        .map(|phrase| phrase.len())
        .max()
        .unwrap_or(0)
}

/// Whether `token` is a pause: a comma, full stop or dash.
pub(super) fn is_pause(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Comma | Kind::Stop | Kind::Dash)
}

/// Whether a hedge follows `tokens[end]` after only pauses and fillers, so the
/// hymn number before it is called off: "hymn 100, maybe", "hymn 2, wait, no".
pub(super) fn hedge_follows(tokens: &[Token<'_>], end: usize) -> bool {
    let rest = tokens.get(end..).unwrap_or_default();
    // "Actually no" is a hedge of its own, so look before skipping "actually".
    let plain = rest
        .iter()
        .take_while(|t| is_pause(t) || t.is_any(FILLER))
        .count();
    if rest[plain..]
        .first()
        .is_some_and(|token| token.is_word("later"))
        && later_other_talk(&rest[plain..])
    {
        return false;
    }
    // "hold on" or "not yet" calls it off. A "wait" or "no" may lead into a fix ("hymn 2, no,
    // wait, 3"), which the rest of this reads.
    let leads = rest[plain..].first().is_some_and(|token| {
        token.is_any(&[
            "wait", "no", "nope", "sorry", "actually", "oh", "okay", "ok",
        ])
    });
    if hedge_len(&rest[plain..]) > 0 || !leads && puts_off(&rest[plain..]) == Some(PutOff::Wait) {
        return true;
    }
    let skip = rest
        .iter()
        .take_while(|token| {
            is_pause(token) || token.is_any(FILLER) || token.is_any(&["wait", "actually", "oh"])
        })
        .count();
    let rest = &rest[skip..];
    // A bare "no" that ends the thought; "no one came" is talk. After a pause it
    // is a hedge unless a number or another correction word follows.
    // A "no" and a comma that end the text go on ("hymn 23, no," / "sorry, 32"), so the call
    // is held as a card for the next fragment to decide.
    let open_no = rest.len() == 2 && rest[1].kind == Kind::Comma;
    let bare_no = rest.first().is_some_and(|token| token.is_word("no"))
        && !open_no
        && rest.get(1).is_none_or(is_pause)
        && {
            let next = 1 + rest[1..].iter().take_while(|t| is_pause(t)).count();
            rest.get(next).is_none_or(|token| {
                !token.is_any(&["wait", "actually", "oh"])
                    && !token.is_any(FILLER)
                    && hymn_value(rest, next).is_none()
            })
        };
    hedge_len(rest) > 0 || bare_no
}

/// How many tokens a hedge takes at the start of `tokens`, or 0.
pub(super) fn hedge_len(tokens: &[Token<'_>]) -> usize {
    take_back_len(tokens).max(phrase_len(tokens, SWITCHES))
}

/// How many tokens a take-back takes at the start of `tokens`, or 0.
pub(super) fn take_back_len(tokens: &[Token<'_>]) -> usize {
    phrase_len(tokens, TAKE_BACKS).max(take_back_phrase_len(tokens))
}

/// Whether the cue at byte `start` is part of a statement said after a refusal: "never mind, the
/// choir will sing first" names no song. An order right after it ("never mind, let's sing X",
/// "no be am, make we sing X") is a new call and still counts.
pub(super) fn states_after_refusal(tokens: &[Token<'_>], start: usize, after_call: bool) -> bool {
    let cue = tokens.partition_point(|token| token.start < start);
    let refusal = (0..cue).rev().find_map(|at| {
        let len = take_back_phrase_len(&tokens[at..]);
        (len > 0 && at + len <= cue).then_some((at, at + len))
    });
    // A refusal in an earlier sentence is done with: "Never mind. Our next song is Amazing Grace."
    // One that opens the text with no call just made has none to take back:
    // "Forget it, the choir will sing Way Maker" says what is sung now.
    let Some((start, end)) = refusal else {
        return false;
    };
    let opens = tokens[..start].iter().all(|token| {
        !matches!(token.kind, Kind::Word(_)) || token.is_any(FILLER) || token.is_any(ADDRESS_WORDS)
    });
    if opens && !after_call {
        return false;
    }
    let said = &tokens[end..cue];
    !said.iter().any(|token| token.kind == Kind::Stop)
        && said.iter().any(|token| {
            matches!(token.kind, Kind::Word(_))
                && !token.is_any(FILLER)
                && !token.is_any(ADDRESS_WORDS)
                && !token.is_any(&[
                    "make", "we", "una", "let", "let's", "us", "please", "abeg", "now", "so",
                    "and", "then", "okay", "ok",
                ])
        })
}

/// Whether a take-back that nothing but filler and more hedges follows ends
/// `text`, as in "let's sing hymn 2, maybe not". The call it follows is off.
pub(super) fn ends_on_take_back(text: &str) -> bool {
    let tokens = tokenize(text);
    let filler = |token: &Token<'_>| is_pause(token) || token.is_any(HEDGE_TAIL);
    (0..tokens.len()).any(|at| {
        let back = take_back_len(&tokens[at..]);
        if back > 0 {
            let mut next = at + back;
            while next < tokens.len() {
                let more = take_back_len(&tokens[next..]);
                if more > 0 {
                    next += more;
                } else if filler(&tokens[next]) {
                    next += 1;
                } else {
                    return false;
                }
            }
            return true;
        }
        // "On second thought, no" says no after its pause.
        let switch = phrase_len(&tokens[at..], &SWITCHES[..1]);
        let rest = &tokens[at + switch..];
        let said = rest
            .iter()
            .take_while(|token| token.kind == Kind::Comma)
            .count();
        switch > 0
            && rest
                .get(said)
                .is_some_and(|token| token.is_any(&["no", "not"]))
            && rest[said + 1..].iter().all(filler)
    })
}

/// Whether `text` ends on "on second thought", so what it names is not final.
pub(super) fn ends_on_switch(text: &str) -> bool {
    let tokens = tokenize(text);
    let end = tokens
        .iter()
        .rposition(|t| !is_pause(t))
        .map_or(0, |last| last + 1);
    end >= 3 && phrase_len(&tokens[end - 3..end], &SWITCHES[..1]) == 3
}

/// Whether `text` opens with a take-back, so a number held from the last
/// fragment was called off.
pub(super) fn opens_with_take_back(text: &str) -> bool {
    let tokens = tokenize(text);
    let skip = tokens.iter().take_while(|token| is_pause(token)).count();
    hedge_len(&tokens[skip..]) > 0
}
