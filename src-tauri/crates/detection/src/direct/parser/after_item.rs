//! Whether the words after an item say it is not called for now.

use super::clauses::{calls, clause_words, modal, says_no, says_no_in, speaker, AUX, CALL_VERBS};
use super::later::{defers, defers_item, feast_at, next_deferral, SERVICE_PARTS};
use super::numbers::parse_spoken_number;
use super::put_offs::{puts_off, PutOff};
use super::room::addressing;
use super::tokens::{lowered, tokenize, Kind, Token};
use crate::direct::past_talk::TIMES;
use crate::direct::sentences::first_sentence;
use crate::direct::translations::translation_command;

/// [`negates_after`], and the talk that makes a verse somebody else's or a favourite.
pub(crate) fn negates_verse_after(after: &str) -> bool {
    read_after(after, |words, comma, quoted| {
        defers_item(words, comma, quoted)
            || says_no_after(words, comma)
            || recalls_after(words)
            || bare_phrase(words, comma)
    }) || says_no_after_statement(after)
        || put_off_after(after)
}

/// Words after a verse that make it somebody else's reading or a favourite, not a call: "will be
/// read by sister Ama", "is my favourite verse". Songs keep their own reading of these.
fn recalls_after(words: &[&str]) -> bool {
    match words {
        ["will" | "shall", "be", done, rest @ ..] => {
            // "Isaiah 53:5 will be read now" is the order given in the passive.
            matches!(
                *done,
                "read" | "sung" | "recited" | "shared" | "taught" | "preached"
            ) && !rest.iter().take(4).any(|word| *word == "now")
        }
        ["is" | "was", rest @ ..] => {
            let near = &rest[..rest.len().min(4)];
            // "John 3:16 is probably the most famous verse in America" is a remark too.
            let most = near
                .iter()
                .position(|word| *word == "most")
                .is_some_and(|at| {
                    matches!(
                        rest.get(at + 2),
                        Some(&("verse" | "scripture" | "passage" | "text"))
                    )
                });
            most || near
                .iter()
                .any(|word| matches!(*word, "favourite" | "favorite"))
        }
        _ => false,
    }
}

/// Whether the clause after an item is only a time or place phrase with no verb, as in "tonight",
/// "this evening", "at the vigil" or "in the second service". It says when or where something is
/// meant, so the item is not an order yet. Present time ("today", "now"), a translation, and
/// where the item is to be found ("in your Bibles") leave it as it is. A verb, a speaker, a
/// number or a call makes it a clause of its own, which the other readers judge.
fn bare_phrase(words: &[&str], comma: bool) -> bool {
    const PLACE: &[&str] = &["in", "at", "on", "during"];
    const DETERMINERS: &[&str] = &["the", "a", "an", "this", "that", "these", "those", "our"];
    const NOW: &[&str] = &["today", "now", "morning", "moment", "present", "time"];
    // Where the item is found or shown, and the first words of a verse read straight after it.
    const FOUND: &[&str] = &[
        "your",
        "my",
        "bible",
        "bibles",
        "hymnal",
        "hymnals",
        "hymnbook",
        "songbook",
        "supplement",
        "book",
        "books",
        "page",
        "beginning",
        "screen",
        "screens",
        "slide",
        "slides",
        "projector",
        "testament",
        "spirit",
    ];
    // "in the name of Jesus" and "in the strength of the Lord" are the words of a prayer or verse.
    const VERBS: &[&str] = &[
        "be", "been", "being", "have", "has", "had", "do", "it", "of",
    ];
    // "for the Lord is good" is a verse, so a "for" phrase needs a time in it to be one.
    let when = |word: &str| {
        TIMES.contains(&word) || matches!(word, "evening" | "afternoon" | "tonight" | "tomorrow")
    };
    // "Hymn 72," then "at 6 pm" puts it off, but "Let us sing hymn 210 at 5 pm" is a call.
    let number = |word: &str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let clock_tail =
        |word: &&str| matches!(*word, "am" | "pm" | "o'clock" | "sharp") || number(word);
    let clocked = comma
        && match words {
            ["at", "half", "past", hour] => number(hour),
            ["at", rest @ ..] => {
                let rest = rest.strip_prefix(&["the"]).unwrap_or(rest);
                let hour = rest
                    .first()
                    .is_some_and(|hour| *hour != "one" && number(hour));
                let cut = rest
                    .iter()
                    .position(|word| !clock_tail(word))
                    .unwrap_or(rest.len());
                hour && match &rest[cut..] {
                    [] | ["tonight" | "tomorrow"] | ["this", "evening"] => true,
                    ["service" | "services" | "meeting"] => rest.len() > cut,
                    ["on", day] => when(day),
                    _ => false,
                }
            }
            _ => false,
        };
    if clocked {
        return true;
    }
    // "At our Bible study" is an event, where "in your Bible" is the book.
    let event = words.windows(2).any(|pair| {
        pair[0] == "bible" && matches!(pair[1], "study" | "studies" | "class" | "school")
    });
    let shaped = match words {
        ["tonight" | "tomorrow", ..] => true,
        ["this" | "next" | "every" | "each", time, ..] => when(time),
        ["for", det, ..] => DETERMINERS.contains(det) && words.iter().any(|word| when(word)),
        [place, det, _, ..] => {
            // "At our vigil" and "in our next service" are events; "in our hearts" is a verse.
            let ours = *det != "our"
                || matches!(*place, "at" | "during")
                || words
                    .iter()
                    .any(|word| matches!(*word, "next" | "coming" | "service" | "services"));
            PLACE.contains(place) && DETERMINERS.contains(det) && ours
        }
        _ => false,
    };
    shaped
        && words.len() <= 6
        && !words.iter().any(|word| {
            NOW.contains(word)
                || (FOUND.contains(word) && !(event && *word == "bible"))
                || VERBS.contains(word)
                || AUX.contains(word)
                || speaker(word)
                || modal(word)
                || calls(word)
                || word.contains(|ch: char| ch.is_ascii_digit())
        })
        && translation_command(&words.join(" ")).is_none()
}

/// Whether the words right after an item say no to it: "isn't the verse I want", "is not our
/// text", "won't be sung", "we'll come to it later". Only the first two words count, so a quote
/// after the item ("John 14:1 says let not your heart be troubled") is no negation of it. A
/// comma right after the item is read past ("John 3:16, we are not reading it today"), but then
/// it takes a subject and a call, or "not yet": "Psalm 23:1, I shall not want" and "Isaiah
/// 41:10, fear not" are quotes.
pub(crate) fn negates_after(after: &str) -> bool {
    // A title shaped like a place ("At the Cross") reads as one too. Capitals can't tell it from
    // "at the Easter Vigil", and a card costs one key press where a wrong queue costs the room.
    read_after(after, |words, comma, quoted| {
        defers_item(words, comma, quoted)
            || says_no_after(words, comma)
            || bare_phrase(words, comma)
    }) || says_no_after_statement(after)
        || put_off_after(after)
}

/// Whether the words after an item, in the same fragment, are a put-off as the next fragment
/// would be: "John 3:16, wait.", "Hymn 45. Hold on." Only the first two sentences count.
fn put_off_after(after: &str) -> bool {
    const WAITS: &[&str] = &[
        "wait", "hold", "hang", "stop", "later", "give", "bear", "pause", "easy", "chill", "not",
    ];
    let low = lowered(after);
    let rest = skip_reference(low.trim_start());
    // `lowered` swaps ’ for ' and may change byte lengths, so find the tail by characters.
    let skipped = low.chars().count().saturating_sub(rest.chars().count());
    let start = after
        .char_indices()
        .nth(skipped)
        .map_or(after.len(), |(at, _)| at);
    let tail = &after[start..];
    // A fragment cut off on "no" waits for its fix, so only a closed one refuses. One that opens
    // on a wait word puts it off at once, closed or not.
    let closed = tail.trim_end().ends_with(['.', '!', '?']);
    let letters = |c: char| !c.is_alphabetic();
    let head = tail
        .trim_start_matches(letters)
        .split(letters)
        .next()
        .unwrap_or_default();
    if !closed && !WAITS.iter().any(|wait| head.eq_ignore_ascii_case(wait)) {
        return false;
    }
    // A bare "wait" may lead into a fix, so an open one needs a second word ("hold on").
    let tokens = tokenize(tail);
    let mut words = tokens
        .iter()
        .filter(|token| matches!(token.kind, Kind::Word(_)));
    let opens = words.clone().count() > 1 && words.next().is_some_and(|word| word.is_any(WAITS));
    let first = first_sentence(tail).len();
    // A number after it names a fix ("no wait, 8 38").
    // "one moment" counts time and "not this one" points back, so their "one" names no item
    // ("2 minutes" may be a fix's number).
    let names = |(at, token): (usize, &Token<'_>)| {
        let one = tail[token.start..token.end].eq_ignore_ascii_case("one");
        let moment = tokens
            .get(at + 1)
            .is_some_and(|next| next.is_word("moment"));
        let this = at > 0 && tokens[at - 1].is_any(&["this", "that"]);
        token.is_number() && !(one && (moment || this))
    };
    if tokens.iter().enumerate().any(names) {
        return false;
    }
    // Each of the first two sentences is read with the words after it, since "Stop! God so
    // loved the world" is the sermon and "Stop." alone is not.
    let second = tokens.partition_point(|token| token.start <= first);
    let off = |at: usize| match puts_off(&tokens[at..]) {
        Some(PutOff::Wait) => closed || opens,
        Some(PutOff::No) => closed,
        _ => false,
    };
    off(0) || off(second)
}

/// "John 3:16 is the verse everyone knows, but today we will not read it": a clause about the
/// item comes first, and the next one says no to it.
fn says_no_after_statement(after: &str) -> bool {
    let low = lowered(first_sentence(after));
    let mut parts = skip_reference(low.trim_start())
        .split([',', ';'])
        .map(clause_words);
    let about = parts
        .next()
        .is_some_and(|words| matches!(words.first(), Some(&("is" | "was"))));
    let Some(next) = parts.next().filter(|_| about) else {
        return false;
    };
    let skip = next
        .iter()
        .take_while(|word| matches!(**word, "but" | "and" | "so"))
        .count();
    let time = next[skip..]
        .iter()
        .take_while(|word| matches!(**word, "today" | "now"))
        .count();
    says_no_after(&next[skip + time..], true)
}

/// Whether `word` is part of a reference: a number or a "chapter" or "verse" word.
fn reference_part(word: &str) -> bool {
    word.contains(|ch: char| ch.is_ascii_digit())
        || matches!(word, "chapter" | "verse" | "verses" | "v" | "vs")
        || parse_spoken_number(word).is_some()
}

/// `rest` past what is left of a reference: "3 verse 16", "300 and 20", "8:28 to 30". The "one" of
/// "one more time" is not part of it.
fn skip_reference(mut rest: &str) -> &str {
    let again = |rest: &str| {
        let mut words = rest.split([' ', ',', '.']).skip(1);
        matches!(words.next(), Some("more" | "last"))
            && matches!(words.next(), Some("time" | "times"))
    };
    while let Some(end) = rest.find([' ', ',']).filter(|_| !again(rest)) {
        let next = rest[end..].trim_start_matches(' ');
        let joins = matches!(
            &rest[..end],
            "and" | "to" | "through" | "thru" | "till" | "until"
        ) && next.split([' ', ',']).next().is_some_and(reference_part);
        if !(reference_part(&rest[..end]) || joins) {
            break;
        }
        rest = next;
    }
    rest
}

/// What follows the right number in ", no, not 3:17 but 3:18", with the wrong one and the "but"
/// (and a "rather") cut away.
fn after_fix(rest: &str) -> Option<&str> {
    let rest = rest.trim_start_matches([',', ' ']);
    let rest = rest.strip_prefix("no,").map_or(rest, str::trim_start);
    let (denied, right) = rest.strip_prefix("not ")?.split_once(" but ")?;
    let denied = denied.trim_end_matches([',', ' ']);
    let right = right.trim_start();
    denied
        .split(' ')
        .all(reference_part)
        .then(|| right.strip_prefix("rather ").unwrap_or(right))
}

/// Where the date starts in "and hymn 301 next Sunday": the other items of a list, with nothing
/// said about them, then a date that puts them off.
fn dated_list(words: &[&str]) -> Option<usize> {
    if words.first() != Some(&"and") {
        return None;
    }
    let end = words.iter().rposition(|word| reference_part(word))? + 1;
    let said = |word: &&str| speaker(word) || modal(word) || CALL_VERBS.contains(word);
    let dated = matches!(words.get(end), Some(&("next" | "tomorrow" | "on")))
        && defers(&words[end..]) == Some(0);
    (dated && end <= 8 && !words[..end].iter().any(said)).then_some(end)
}

/// Runs `read` on the words that follow an item, past the rest of its reference and a comma,
/// with whether that comma was there and whether the next clause goes on with a verse's own words
/// ([`quotes_on`]). A link word before the subject ("which we are not going to") is cut.
pub(super) fn read_after<R>(after: &str, read: impl FnOnce(&[&str], bool, bool) -> R) -> R {
    let sentence = first_sentence(after);
    // "Turn to John 3:16. But first, let us pray." goes on in the next sentence, which is read
    // as a clause after a comma when it opens that way.
    let after = match next_deferral(&after[sentence.len()..]) {
        Some(next) => lowered(&format!("{sentence}, {next}")),
        None => lowered(sentence),
    };
    // What is left of the reference comes first: "John 3 verse 16 is not our text", "Hymn 300
    // and 20 next week", "Romans 8:28 to 30", then maybe a comma.
    let mut rest = skip_reference(after.trim_start());
    // "John 3:16, no, not 3:17 but 3:18 next week": what the fix leaves is the item.
    if let Some(right) = after_fix(rest) {
        rest = skip_reference(right);
    }
    let comma = rest.starts_with(',');
    rest = rest.trim_start_matches([',', ' ']);
    // "Hymn 72, no, not today", "Hymn 72, uh, we won't" and "Hymn 72, my people, we won't": the
    // "no", "uh" or address only starts it.
    let mut parts = rest.split([',', ';']).map(str::trim);
    // "abeg" and "please" before a deferral ask for it, as an address does.
    let first = parts.by_ref().find(|part| {
        let words = clause_words(part);
        !addressing(&words) && !matches!(words.as_slice(), ["abeg" | "please"])
    });
    let first = first.unwrap_or_default();
    // Whether the next clause goes on with a verse's own words: "in a moment, in the twinkling
    // of an eye". Any other clause after a time phrase leaves the item put off.
    let quoted = parts
        .next()
        .is_some_and(|part| quotes_on(&clause_words(part)));
    let words = clause_words(first);
    let mut words = words.as_slice();
    // "Hymn 72, and not today" refuses as "Hymn 72, not today" does, and so does "abeg no be".
    if let ["and" | "but", "not", ..] | ["abeg", "no", ..] = words {
        words = &words[1..];
    }
    // "Hymn 300 and hymn 301 next Sunday", "John 3:16 and Romans 8:28 tomorrow": the date after
    // the last item is for all of them. A plain "later" may be for that one alone.
    if let Some(end) = dated_list(words) {
        words = &words[end..];
    }
    // "John 3:16, and verse 17 we will read later": the next verse belongs to the item too.
    if words.first() == Some(&"and") && words.get(1).is_some_and(|word| reference_part(word)) {
        let skip = words[1..]
            .iter()
            .take_while(|word| reference_part(word))
            .count();
        words = &words[1 + skip..];
    }
    // "Romans 8:28, brothers and sisters we are not reading it": an address with no comma after
    // it comes before the subject.
    let said_to = (2..=3)
        .find(|&at| words.get(at).is_some_and(|word| speaker(word)) && addressing(&words[..at]));
    words = &words[said_to.unwrap_or(0)..];
    // "Hymn 72, which we are not singing": a link word before the subject.
    // A time word is no link: "later we will read it" puts the item off.
    let link = |word: &str| {
        !matches!(
            word,
            "after" | "when" | "once" | "before" | "later" | "shortly" | "tomorrow"
        )
    };
    if words.get(1).is_some_and(|word| speaker(word)) && link(words[0]) {
        // "which we celebrate at Christmas" says where the item is from, not when it is read,
        // but "which we will read at Easter" puts it off.
        let relative = matches!(words[0], "which" | "that");
        words = &words[1..];
        let feast = (0..words.len()).position(|at| feast_at(words, at));
        let feast = feast.filter(|&at| relative && !words[..at].iter().any(|word| calls(word)));
        words = &words[..feast.unwrap_or(words.len())];
    }
    read(words, comma, quoted)
}

/// Whether the clause after a time phrase carries on a verse: "in the twinkling of an eye" after
/// "in a moment". A clause that names a time or an event ("in the evening service") or any other
/// talk does not, so it is the narrowest shape: "in the ... of ..." with no time word in it.
fn quotes_on(words: &[&str]) -> bool {
    let timed = |word: &&str| {
        TIMES.contains(word)
            || SERVICE_PARTS.contains(word)
            || matches!(
                *word,
                "morning" | "evening" | "afternoon" | "today" | "tomorrow"
            )
    };
    words.starts_with(&["in", "the"]) && words.contains(&"of") && !words.iter().any(timed)
}

/// Whether what a "not" after an item goes on to say refuses it. A time ("today"), a speaker
/// ("we"), a call ("reading") or the item's role ("our text", "in the hymnal") does. Quotes and
/// plain description do not: "it's not by might", "it is not a long verse".
fn refuses(rest: &[&str]) -> bool {
    let role = |word: &&str| {
        matches!(
            *word,
            "text" | "verse" | "reading" | "passage" | "hymn" | "scripture" | "hymnal" | "book"
        ) || SERVICE_PARTS.contains(word)
    };
    let rest = &rest[..rest.len().min(8)];
    // A fragment that ends on "not" has not said what it refuses yet.
    rest.is_empty()
        || defers(rest).is_some()
        || rest.iter().enumerate().any(|(at, &word)| {
            let time = matches!(
                word,
                "today" | "now" | "yet" | "tonight" | "morning" | "time"
            );
            time || matches!(word, "sung" | "sang")
                // "we're not reading it", "that's not what I want", but not "it is not
                // something we have seen".
                || speaker(word)
                    && (at == 0 || rest.get(at + 1).is_some_and(|next| {
                        matches!(*next, "want" | "mean" | "meant" | "need")
                    }))
                || calls(word)
                || matches!(word, "our" | "my" | "your" | "the" | "this" | "that")
                    && rest[at + 1..].iter().take(2).any(role)
                // "that one" is the item, but the quote "not for the one who believes" is not.
                || matches!(word, "this" | "that" | "dis" | "dat")
                    && rest.get(at + 1) == Some(&"one")
        })
}

/// "we will not read the whole chapter" cuts the reading short, so the verse just called stands.
fn trims_reading(rest: &[&str]) -> bool {
    let near = &rest[..rest.len().min(3)];
    // "going to read": the verb that counts is the last one.
    let Some(at) = near.iter().rposition(|word| calls(word)) else {
        return false;
    };
    matches!(
        &rest[at + 1..],
        ["the", "whole" | "entire" | "rest", ..]
            | ["all" | "more" | "everything", ..]
            | ["it", "all", ..]
    )
}

pub(super) fn says_no_after(words: &[&str], comma: bool) -> bool {
    match words {
        [first, ..] if says_no(first) => !comma,
        // Pidgin "no be today o", "no be that one", but not "no be so" or "no be lie".
        ["not", "yet", ..] => true,
        ["no", "be", rest @ ..] => refuses(rest),
        // "Hymn 72, not this one" or "not this verse", but not the quote "not by might". A
        // fragment that ends on "not" is held instead, and "not that one" or a number after
        // it is a correction.
        ["not", rest @ ..] if !rest.is_empty() && !rest.starts_with(&["that", "one"]) => {
            !rest
                .iter()
                .any(|word| word.contains(|ch: char| ch.is_ascii_digit()))
                && refuses(rest)
        }
        [subject, no, rest @ ..] if says_no(no) || *no == "never" => {
            (speaker(subject) || matches!(*subject, "it" | "this")) && refuses(rest)
        }
        // "John 3:16 we are not reading today", but not "I shall not want".
        [subject, aux, "not" | "never", rest @ ..] if speaker(subject) => {
            AUX.contains(aux) && rest.iter().take(3).any(|word| calls(word)) && !trims_reading(rest)
        }
        // Pidgin: "Hymn 72 we no go sing am", "we no dey sing", "e no dey for the book".
        [subject, "no", next, ..] if speaker(subject) => says_no_in(&["no", next]),
        ["e", "no", rest @ ..] => refuses(rest),
        // "it is not our text today", but not the quote "it is not by might".
        ["it" | "this" | "that", aux, "not" | "never", rest @ ..]
        | [aux, "not" | "never", rest @ ..] => AUX.contains(aux) && refuses(rest),
        _ => false,
    }
}
