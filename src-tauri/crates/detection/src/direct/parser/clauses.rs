//! The clause an item stands in: where it starts, who acts in it and whether it says no.

use super::carry::BREAK;
use super::gaps::names_a_book_word;
use super::numbers::parse_spoken_number;
use super::tokens::{among, is_filler};
use crate::direct::sentences::last_sentence;

/// "won't", or "wont" with the apostrophe left out.
pub(super) fn says_no(word: &str) -> bool {
    const BARE: [&str; 11] = [
        "dont", "wont", "cant", "didnt", "isnt", "arent", "wasnt", "shouldnt", "wouldnt",
        "couldnt", "doesnt",
    ];
    word.ends_with("n't") || BARE.contains(&word)
}

/// Words that call for an item. A negation right before one says no to the call, as in
/// "don't turn to John 3:16" and "let's not sing hymn 72". One further back belongs to other
/// talk: "Don't be afraid, turn to Isaiah 41:10".
pub(crate) const CALL_VERBS: &[&str] = &["sing", "read", "turn", "open", "go"];

/// A word that makes a call a statement: "we will sing", "I don't think we'll sing".
pub(super) fn modal(word: &str) -> bool {
    let tail = |end: &str| {
        word.len()
            .checked_sub(end.len())
            .and_then(|at| word.get(at..))
            .is_some_and(|tail| tail.eq_ignore_ascii_case(end))
    };
    tail("'ll")
        || tail("'d")
        || among(
            word,
            &[
                "will", "shall", "would", "should", "could", "can", "may", "might", "must", "gonna",
            ],
        )
}

/// The clause an item ends: after the last sentence end, "but", or a "so" that joins two
/// clauses (after a comma, as in ", so we'll sing"). "I don't think so, but" cuts at "but"
/// and "I'm not so sure" does not cut. Pass it [`lowered`] text.
pub(crate) fn clause(lowered: &str) -> &str {
    let sentence = last_sentence(lowered);
    let (mut from, mut joins) = (0, true);
    for raw in sentence.split_whitespace() {
        let word = raw.trim_matches(|ch: char| !ch.is_alphanumeric());
        if word == "but" || word == "so" && joins {
            from = raw.as_ptr() as usize - sentence.as_ptr() as usize + raw.len();
        }
        joins = raw.ends_with(',');
    }
    &sentence[from..]
}

/// The words of `clause`. A comma does not end one, since Whisper puts a comma round every
/// "uh". A "no" before a comma that opens the clause or follows a number is a correction ("No,
/// turn to", "John 3 16 no, I mean 17"), so it is dropped. After other words it says no: "make
/// we no, uh, sing".
pub(crate) fn clause_words(clause: &str) -> Vec<&str> {
    clause_spans(clause)
        .into_iter()
        .map(|(_, word)| word)
        .collect()
}

/// [`clause_words`] with the byte offset each word starts at, so a prefix is counted without
/// reading it again.
pub(super) fn clause_spans(clause: &str) -> Vec<(usize, &str)> {
    let separator = |ch: char| !(ch.is_alphanumeric() || ch == '\'');
    let numbered = |word: &&str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let mut words: Vec<(usize, &str)> = Vec::new();
    let mut at = 0;
    let mut pieces = clause.split_inclusive(separator).peekable();
    while let Some(piece) = pieces.next() {
        let start = at;
        at += piece.len();
        let mut word = piece.trim_end_matches(separator);
        let correction =
            word == "no" && piece.ends_with(',') && words.last().is_none_or(|&(_, w)| numbered(&w));
        // "we're not" reads as "we are not", so the contraction hides no negation.
        let negates = pieces
            .peek()
            .is_some_and(|next| matches!(next.trim_end_matches(separator), "not" | "never"));
        let split = [("'re", "are"), ("'m", "am"), ("'s", "is"), ("'ll", "will")]
            .into_iter()
            .find(|&(tail, _)| negates && word != "let's" && word.ends_with(tail));
        let mut start_word = start;
        if let Some((tail, full)) = split {
            words.push((start, &word[..word.len() - tail.len()]));
            start_word += word.len() - tail.len();
            word = full;
        }
        if !(word.is_empty() || correction) {
            words.push((start_word, word));
        }
    }
    words
}

/// Where the last pause in `clause` ends, as (after a comma, after a comma or a fragment
/// break). A break is no pause when the first fragment ends in a negated call ("we are not
/// singing" / "hymn 72"). A comma beside "uh" or "um" is no pause. `spans` are the words of
/// `clause` from [`clause_spans`].
pub(super) fn pauses(clause: &str, spans: &[(usize, &str)]) -> (usize, usize) {
    let filler = |word: Option<&str>| word.is_some_and(is_filler);
    let (mut comma, mut pause) = (None, None);
    let all: Vec<&str> = spans.iter().map(|s| s.1).collect();
    for (at, mark) in clause.rmatch_indices([',', BREAK]) {
        let head = spans.partition_point(|s| s.0 < at);
        let tail = spans.partition_point(|s| s.0 < at + mark.len());
        let (before, after) = (&all[..head], &all[tail..]);
        // "I shall not want" / "Psalm 23:1" is a pause. "Not" / "John 3:16", "we are not
        // singing" / "hymn 72" and "we will not be" / "reading John 3:16" are one sentence.
        let last = &before[before.len().saturating_sub(4)..];
        // A bare call opening the next fragment only joins talk that hangs on a verb ("We
        // don't want to" / "read"), not "Don't be afraid" / "turn to", which is two sentences.
        let bare =
            !last.iter().any(|w| calls(w)) && after.first().is_some_and(|w| CALL_VERBS.contains(w));
        let called = last.iter().chain(after.first()).any(|w| calls(w)) && !bare;
        // Pidgin "We no" / "go read", "Una no" / "dey read", "We no dey" / "read".
        let verbish = |w: &&str| pidgin_verb(w) || CALL_VERBS.contains(w);
        let pidgin = last[last.len().saturating_sub(2)..].contains(&"no")
            && before.last().is_some_and(|w| *w == "no" || verbish(w))
            && after.first().is_some_and(verbish);
        let one_sentence = before.last().is_some_and(|w| says_no_in(&[w]) || hangs(w))
            || called && says_no_in(last)
            || pidgin;
        let split = mark == "," || !one_sentence;
        if split && !filler(before.last().copied()) && !filler(after.first().copied()) {
            pause.get_or_insert(at + mark.len());
            if mark == "," {
                comma = Some(at + mark.len());
                break;
            }
        }
    }
    (comma.unwrap_or(0), pause.unwrap_or(0))
}

/// A word that opens a thought: "I don't think" / "we read".
pub(super) fn thinks(word: &str) -> bool {
    matches!(
        word,
        "think" | "know" | "sure" | "if" | "whether" | "believe"
    )
}

/// A word that leaves a sentence open: "I don't think" / "we read", "We don't want to" / "read".
pub(super) fn hangs(word: &str) -> bool {
    let said = ["that", "to", "we", "i", "you", "they", "una", "he", "she"];
    thinks(word) || said.contains(&word)
}

/// A Pidgin verb that a "no" goes with: "we no dey read", "una no fit sing".
pub(super) fn pidgin_verb(word: &str) -> bool {
    matches!(word, "go" | "fit" | "dey" | "wan" | "need" | "be")
}

/// Whether a clause says no. A "no" says it unless it is a label ("hymn no 72"), "no matter",
/// or a correction before a comma. Any other word after it makes it one, as in Pidgin "we no
/// dey read" and "una no need open".
pub(super) fn says_no_in(words: &[&str]) -> bool {
    words.iter().enumerate().any(|(at, &word)| {
        let next = words.get(at + 1);
        let label = |next: &&str| {
            *next == "matter"
                || next.starts_with(|ch: char| ch.is_ascii_digit())
                || parse_spoken_number(next).is_some_and(|_| *next != "one")
                || names_a_book_word(next)
        };
        matches!(word, "not" | "never" | "cannot" | "nobody")
            || says_no(word)
            // "Skip to verse 31" goes there.
            || word == "skip"
                && !next.is_some_and(|next| {
                    matches!(*next, "to" | "ahead" | "on" | "down" | "forward")
                })
            || word == "none" && next == Some(&"of")
            || word == "no" && next.is_some_and(|next| !label(next))
    })
}

/// Whether a call with `lead` before it is a statement: "we read", "the elders read", "I no go
/// read". It is when any word comes before it. An order has none, or an order word: "make we
/// sing", "let the choir sing", "please sing", "everybody sing". Says who, or `None` for an
/// order. A vocative before a comma is cut off before this ("Brethren, turn to").
pub(super) fn subject<'a>(lead: &[&'a str]) -> Option<&'a str> {
    let gap = |word: &&str| {
        matches!(
            *word,
            "go" | "fit" | "no" | "never" | "just" | "also" | "all"
        ) || says_no(word)
    };
    let at = lead.iter().rposition(|word| !gap(word))?;
    let order = lead[at.saturating_sub(3)..=at].iter().any(|word| {
        matches!(
            *word,
            "let"
                | "let's"
                | "make"
                | "please"
                | "abeg"
                | "now"
                | "and"
                | "so"
                | "everybody"
                | "everyone"
                | "church"
                | "as"
                | "while"
                | "once"
        )
    });
    (!order).then_some(lead[at])
}

pub(super) const AUX: &[&str] = &[
    "is", "was", "are", "am", "will", "would", "does", "did", "shall", "should",
];

pub(super) fn speaker(word: &str) -> bool {
    among(word, &["we", "they", "una", "i"])
}

/// A call verb, or its "-ing" form: "read", "reading".
pub(super) fn calls(word: &str) -> bool {
    CALL_VERBS.contains(&word) || CALL_VERBS.contains(&word.strip_suffix("ing").unwrap_or(word))
}
