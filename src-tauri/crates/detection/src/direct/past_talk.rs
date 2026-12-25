//! Whether the talk round an item is about another service: "last week we looked at".

use super::parser;
use super::sentences::{first_sentence, floor_char_boundary, last_sentence};

/// "Last week we looked at Romans 8:28" points back, so it's a card. "looked" and the like
/// only count after "we": a verse can say "saw" too.
const LOOKING_BACK: &[&str] = &["last", "past", "yesterday", "earlier", "ago"];

const WE_DID: &[&str] = &["looked", "studied", "preached", "covered", "sang"];

/// "Romans 8:28 is what we read last week" points back only when one of
/// these comes before the time words. The verse's own words don't count.
const PAST_TALK: &[&str] = &[
    "said", "read", "looked", "preached", "studied", "saw", "covered", "did", "was", "we", "sang",
    "sung", "led",
];

/// "last" before one of these dates talk: "last week", "last time".
pub(crate) const TIMES: &[&str] = &[
    "week",
    "month",
    "year",
    "night",
    "service",
    "time",
    "weekend",
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sabbath",
];

/// The words of the open sentence in `before`, last first, back to a present-time phrase that
/// starts a clause: "and today", "so this week", or one right after a number or a sentence
/// end. "Last week we read Romans 8 and today turn to John 3:16" is about today, but "Earlier
/// this week we read" and "like it was today, we read" are not.
pub(crate) fn since_now(before: &str) -> Vec<&str> {
    let raw: Vec<&str> = last_sentence(before).split_whitespace().rev().collect();
    let mut recent: Vec<&str> = raw
        .iter()
        .map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric()))
        .collect();
    let eq = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let now = (0..recent.len()).find(|&at| {
        let start = match recent[at] {
            word if eq(word, &["today", "tonight"]) => at,
            word if eq(word, &["morning", "evening", "week"])
                && recent.get(at + 1).is_some_and(|prev| eq(prev, &["this"])) =>
            {
                at + 1
            }
            _ => return false,
        };
        // "Last week, and today I want to say, we read" has more talk after it, so it is
        // still about the past. Only a phrase near the call, with no pause after it, ends it.
        let near = start <= 8 && !raw[..start].iter().any(|word| word.ends_with(','));
        near && recent.get(start + 1).is_none_or(|prev| {
            eq(prev, &["and", "but", "so"]) || prev.contains(|ch: char| ch.is_ascii_digit())
        })
    });
    recent.truncate(now.unwrap_or(recent.len()));
    recent
}

/// Whether the talk round a reference or hymn number is about another service: "Last week we
/// looked at" before it, "is what we read last week" or "we sang it last week" after it.
/// A past verb with no time word, like the verse's own "saw", says nothing. `before` has the
/// open sentence of the fragments before it in front,
/// and only the reference's own sentence after it counts.
pub(crate) fn past_talk(before: &str, after: &str, called: bool) -> bool {
    let is = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let recent = since_now(before);
    // "John 3:16 last week, today John 3:17": the "last" follows a number, so
    // it dates the verse before it and says nothing about this one.
    let looked_back = recent.iter().enumerate().any(|(index, word)| {
        let next = index.checked_sub(1).map(|next| recent[next]);
        (is(word, WE_DID) && recent.get(index + 1).is_some_and(|prev| is(prev, &["we"]))
            || is(word, LOOKING_BACK))
            && !recent
                .get(index + 1)
                .is_some_and(|prev| prev.contains(|ch: char| ch.is_ascii_digit()))
            // "Our last hymn" and "At last, John 3:16" are no dates.
            && (!is(word, &["last", "past"]) || next.is_some_and(|next| is(next, TIMES)))
    });
    // "In 2019 we read" and "when I first read" tell a story about another time. A year needs
    // someone doing something after it, so "In 2019" then "turn to John 3:16" is an order.
    let prev = |index: usize| recent.get(index + 1).copied().unwrap_or_default();
    let story = recent.iter().enumerate().any(|(index, word)| {
        let year = word.len() == 4 && word.parse::<u16>().is_ok_and(|y| (1900..2100).contains(&y));
        let subject = recent[..index]
            .iter()
            .any(|word| is(word, &["i", "we", "they"]));
        year && subject && is(prev(index), &["in", "since"])
            || index == 1 && is(word, &["first"]) && is(prev(index), &["i", "we"])
            || is(word, &["to"]) && is(prev(index), &["used"])
            || is(word, &["memorized", "memorised"]) && is(prev(index), &["i", "we", "they"])
            // "When I was 16 I read John 3:16": a story from before, said as the order is not.
            || is(word, &["was", "were"])
                && is(prev(index), &["i", "we"])
                && is(recent.get(index + 2).copied().unwrap_or_default(), &["when"])
            || is(word, &["when"]) && told_when(&recent[..index], &recent[index + 1..])
    });
    // Only the words next to the reference say anything about it.
    let after = &after[..floor_char_boundary(after, after.len().min(120))];
    // A call keeps to its own sentence: "Turn to John 3:16. Last week we talked about grace".
    // A bare item reads on: "Hymn 72. We sang it last week".
    let words_of = |text: &str| -> Vec<String> {
        let split = text.split(|ch: char| !ch.is_alphanumeric());
        split
            .filter(|word| !word.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let own = words_of(first_sentence(after));
    let reads = if called { own.clone() } else { words_of(after) };
    let dated_in = |words: &[String]| {
        words.windows(2).enumerate().any(|(at, pair)| {
            // "Read John 3:16 one last time" is said about now.
            pair[0] == "last" && is(&pair[1], TIMES) && (at == 0 || words[at - 1] != "one")
                || pair[0] == "on" && is(&pair[1], &["sunday", "sabbath"])
        }) || words
            .iter()
            .any(|word| is(word, &["yesterday", "earlier", "previously"]))
    };
    // "Jesus Christ the same yesterday" is the verse, not talk about a past service, so a
    // past verb has to come with it.
    let reads = &reads[..reads.len().min(16)];
    let said = recent
        .iter()
        .copied()
        .chain(reads.iter().map(String::as_str));
    // "I read John 3:16 for the first time" tells of a day gone by, unless it is meant ahead:
    // "we will read it for the first time", "I want to read it".
    let first_time = reads
        .windows(4)
        .any(|run| run[0] == "for" && run[1] == "the" && run[2] == "first" && run[3] == "time")
        && recent.iter().any(|word| is(word, &["i", "we"]))
        && !recent.iter().any(|word| {
            is(
                word,
                &[
                    "will", "shall", "going", "gonna", "let", "let's", "us", "to", "want",
                ],
            )
        });
    looked_back
        || story
        || first_time
        || dated_in(reads) && said.into_iter().any(|word| is(word, PAST_TALK))
        || !called && dated_in(&own)
}

/// Whether the words said after a "when" tell a story: "when Paul wrote", "when we read" after "I
/// remember". `after` is newest first, as is `before`, the words ahead of the "when". "When we
/// read John 3:16 we see love" is no story, and neither is "when you are tired".
fn told_when(after: &[&str], before: &[&str]) -> bool {
    let is = |word: &str, options: &[&str]| options.iter().any(|o| word.eq_ignore_ascii_case(o));
    let recalled = before.iter().take(3).any(|word| {
        is(
            word,
            &[
                "remember",
                "remembered",
                "recall",
                "recalled",
                "day",
                "time",
            ],
        )
    });
    (0..after.len()).rev().take(6).any(|at| {
        let word = after[at];
        let carried = after
            .get(at + 1)
            .is_some_and(|prev| is(prev, &["is", "are", "am", "be", "been"]));
        // Only a verb of reading or preaching: "when he said Romans 5:8" and "when Jesus saw the
        // multitudes" lead into a quote.
        !carried
            && (is(
                word,
                &["wrote", "preached", "quoted", "taught", "shared", "sang"],
            ) || recalled && (parser::past(word) || is(word, &["read"])))
    })
}

/// Whether [`past_talk`], or a negation that governs the reference, says it is not a call.
pub(crate) fn points_back(before: &str, after: &str, called: bool) -> bool {
    // "As we said last week, turn to John 3:16": the order after the comma is its own clause.
    let own = parser::order_after_comma(before);
    past_talk(own.as_deref().unwrap_or(before), after, called)
        || parser::negated(before)
        || parser::told_to_others(before)
        || parser::leaves_for_now(before, after)
        || parser::lists_what_is_done(before, after)
        || if called {
            // A verse can also be asked about, loved, or somebody else's to read.
            parser::negates_verse_after(after)
                || parser::asks_about(before, after)
                || parser::loved_before(before)
        } else {
            parser::negates_after(after)
        }
}
