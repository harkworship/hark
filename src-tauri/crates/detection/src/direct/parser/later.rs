//! Whether the words put an item off to another time: "later", "next Sunday", "after we pray".

use super::carry::BREAK;
use super::clauses::{calls, clause_words, modal, speaker, AUX, CALL_VERBS};
use super::numbers::parse_spoken_number;
use super::put_offs::later_other_talk;
use super::room::addressing;
use super::tokens::{is_filler, lowered, tokenize};
use crate::direct::past_talk::TIMES;
use crate::direct::sentences::{first_sentence, last_sentence};

/// Whether the words say "later", "next week", "on Wednesday", "in two weeks", "after the
/// sermon" or "at the youth service": talk about another time. "Later in life Paul wrote, turn
/// to" is cut by its comma before this is read.
pub(crate) fn defers(words: &[&str]) -> Option<usize> {
    let day = |word: &&str| {
        matches!(
            *word,
            "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday"
        ) || matches!(*word, "saturday" | "sabbath")
    };
    // "in two weeks" but not "in those days", which tells of the past, nor "in three days", which
    // a verse says.
    let count = |word: &&str| {
        *word == "a" || word.parse::<u8>().is_ok() || parse_spoken_number(word).is_some()
    };
    words
        .iter()
        .enumerate()
        .position(|(at, &word)| match (word, words.get(at + 1)) {
        // "Later in the chapter Jesus says" is about the text, not the service.
        ("later", Some(&"in")) if matches!(words.get(at + 2..at + 4), Some(
            ["the", "chapter" | "verse" | "passage" | "book" | "psalm" | "gospel" | "letter"
                | "text" | "story" | "epistle" | "scripture"],
        )) => false,
        ("later" | "tomorrow" | "shortly", _)
        | ("another" | "other", Some(&"time"))
        | ("some", Some(&"other"))
        | ("not", Some(&"now" | &"today" | &"tonight"))
        | ("at" | "during", Some(&"bible"))
        // Pidgin "for house" is "at home".
        | ("for", Some(&"house")) => true,
        _ if feast_at(words, at) => true,
        // A service part named after "after the" is over before the item: "after the flesh"
        // is a verse.
        ("after", Some(_)) if service_part_after(&words[at + 1..], true) => true,
        // "at the close" and "at the end of the service" name a later part of it, and "during the
        // offering" a part that is not this one.
        ("at", Some(&"the")) if closes_service(&words[at + 2..]) => true,
        // "During the service, turn to" says now, so the whole service is no part. "During the
        // offering we will sing" is a plan for then, as "after the sermon we will" is.
        ("during", Some(_))
            if !matches!(words.get(at + 2), Some(&"service" | &"worship" | &"meeting"))
                && service_part_after(&words[at + 1..], true) =>
            true,
        // "These words might be preached to them the next sabbath" is Acts 13:42.
        ("next", Some(&"sabbath")) => at == 0 || words[at - 1] != "the",
        ("next", Some(time)) => TIMES.contains(time),
        // "Not this morning" refuses an item as "not today" does.
        ("not", Some(&"this")) => words.get(at + 2).is_some_and(|time| {
            TIMES.contains(time)
                || matches!(*time, "morning" | "evening" | "afternoon")
        }),
        // "This Sunday" and "this Sabbath" are today's, so only the other days are put off.
        ("on" | "this", Some(next)) => {
            day(next) && (word == "on" || !matches!(*next, "sunday" | "sabbath"))
        }
        // "After we pray we will read": a speaker with more talk after it. "After we read John
        // 3:16, let us pray" has none, so the item is up now.
        ("after", Some(&("we" | "i" | "they" | "una"))) => {
            words[at + 2..].iter().any(|word| modal(word) || speaker(word))
        }
        ("in", Some(next)) => {
            // "in a moment", "in a few minutes", "in a little while".
            let small = |word: &&str| matches!(*word, "few" | "couple" | "little" | "short");
            let skip = words[at + 2..].iter().take_while(|word| small(word)).count();
            let unit = words.get(at + 2 + skip);
            // "in a moment of weakness" is no time.
            let brief = (*next == "a" || small(next) || parse_spoken_number(next).is_some())
                && unit.is_some_and(|unit| {
                    matches!(unit.trim_end_matches('s'), "moment" | "minute" | "while" | "bit")
                })
                && words.get(at + 3 + skip) != Some(&"of");
            brief || count(next) && words.get(at + 2).is_some_and(|unit| {
                matches!(unit.trim_end_matches('s'), "week" | "month" | "year" | "fortnight")
            })
        }
        _ => false,
    })
}

/// "close" or "end of the service" after "at the": the end of the meeting, which is later. "At the
/// end of the age" is a verse's own words.
fn closes_service(words: &[&str]) -> bool {
    matches!(
        words,
        ["close" | "end"]
            | [
                "close" | "end",
                "of",
                "the" | "our",
                "service" | "worship" | "meeting" | "session"
            ]
    )
}

/// Whether the words after "after", "when" or "once" name a part of the service the reading
/// waits on: "the sermon", "this song", "our short break", "offering". Without "the" or "this"
/// "reading" is no part, since "after reading it" is the reading itself. One reader for both
/// ends of a sentence. A past verb is talk about something else ("after the choir sang"), and so
/// is a clause of its own with a doer ("when the church gathers God is there"). `plan` lets a
/// doer follow: "after the sermon we will read it" is the plan the item waits on, where after an
/// item the same words are a plan of their own.
fn service_part_after(words: &[&str], plan: bool) -> bool {
    // "After that the youth will come" is after the item itself, which "that" points at.
    if matches!(
        words,
        ["this" | "that", "the" | "our" | "my" | "your" | "a", ..]
    ) {
        return false;
    }
    let (named, words) = match words {
        ["the" | "our" | "my" | "your" | "this" | "that", rest @ ..] => (true, rest),
        _ => (false, words),
    };
    // One word may come between: "the special number", "the Bible reading".
    let at = words
        .iter()
        .take(2)
        .position(|noun| event(noun) && (named || *noun != "reading"));
    at.is_some_and(|at| {
        let rest = &words[at + 1..];
        !told_past(rest) && (plan || !rest.iter().any(|word| doer(word)))
    })
}

/// Whether `rest` has a past verb that no "has" or "is" carries: "sang", not "has finished".
pub(super) fn told_past(rest: &[&str]) -> bool {
    rest.iter().enumerate().any(|(at, &word)| {
        past(word)
            && !(at > 0 && matches!(rest[at - 1], "has" | "have" | "had" | "is" | "are" | "been"))
    })
}

/// Who can do something in a clause of its own: "we", "he", "God".
fn doer(word: &str) -> bool {
    speaker(word) || matches!(word, "he" | "she" | "god")
}

/// A past verb: "prayed", "sang".
pub(crate) fn past(word: &str) -> bool {
    // Words that end in "-ed" and tell of nothing past: "Turn to John 3:16 after the sermon,
    // beloved".
    const NOT_PAST: &[&str] = &[
        "beloved", "indeed", "blessed", "sacred", "hundred", "wicked", "naked", "learned",
        "needed", "kindred", "crooked", "ragged", "rugged", "hatred",
    ];
    word.len() > 4 && word.ends_with("ed") && !NOT_PAST.contains(&word)
        || matches!(
            word,
            "sang"
                | "spoke"
                | "came"
                | "went"
                | "gave"
                | "took"
                | "ran"
                | "stood"
                | "knelt"
                | "left"
                | "saw"
                | "met"
                | "sat"
                | "told"
                | "said"
                | "was"
                | "were"
                | "wrote"
        )
}

/// Whether `noun` is something the service waits on: "the choir", "the offering".
pub(super) fn event(noun: &str) -> bool {
    EVENTS.contains(&noun) || SERVICE_PARTS.contains(&noun)
}

/// Whether a feast or a service follows the preposition at `at`, which puts the item off.
pub(super) fn feast_at(words: &[&str], at: usize) -> bool {
    matches!(words[at], "in" | "on" | "at" | "for" | "during") && feast(&words[at + 1..])
}

/// Whether a feast or a service follows a preposition: "in December", "on Good Friday", "at the
/// carol service". "This Good Friday" is today's, so only "the" may come between.
pub(super) fn feast(words: &[&str]) -> bool {
    let named = |words: &[&str]| match words {
        ["good", next, ..] => *next == "friday",
        [name, ..] => CALENDAR.contains(name),
        [] => false,
    };
    let service = |words: &[&str]| match words {
        [kind, "service", ..] => {
            matches!(
                *kind,
                "evening" | "afternoon" | "midweek" | "youth" | "carol"
            )
        }
        _ => false,
    };
    named(words) || service(words.strip_prefix(&["the"]).unwrap_or(words))
}

/// Months and feasts: "in December", "on Christmas Eve", "at Easter". "May" is a modal.
const CALENDAR: &[&str] = &[
    "january",
    "february",
    "march",
    "april",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
    "christmas",
    "easter",
    "pentecost",
];

/// What a service has in it, said after "after the": "after the sermon".
pub(super) const SERVICE_PARTS: &[&str] = &[
    "sermon",
    "service",
    "offering",
    "message",
    "prayer",
    "worship",
    "announcements",
    "reading",
    "communion",
    "lord's",
    "benediction",
];

/// Who or what an "after" or "when" can wait on, beside [`SERVICE_PARTS`]: "when the choir
/// finishes", "after this song". Only events: [`refuses`] reads the service parts as the item's
/// role too, and "not the song we planned" refuses nothing.
const EVENTS: &[&str] = &[
    "choir",
    "band",
    "ushers",
    "children",
    "youth",
    "singers",
    "dancers",
    "drama",
    "praise",
    "elders",
    "deacons",
    "church",
    "congregation",
    "meeting",
    "solo",
    "song",
    "number",
    "notices",
    "tithes",
    "hymn",
    "offertory",
    "break",
    "testimonies",
    "testimony",
    "altar",
    "dedication",
    "video",
];

/// Words that lead into a deferral: "at the evening service".
fn leads_in(before: &[&str]) -> bool {
    before
        .iter()
        .all(|word| matches!(*word, "at" | "in" | "on" | "for" | "during" | "the" | "na"))
}

/// Whether the sentence opens with a deferral and a pause: "Next Sunday, we'll read", "Later" /
/// "we'll read". It puts off everything after it, an order too. The deferral is a short clause
/// with no verb in it, after other such clauses ("Brothers and sisters, next Sunday, turn to"),
/// and a "not today" with a name after it ("Not today, Satan, turn to") is said to the name.
/// Pass [`lowered`] text.
pub(crate) fn opens_deferred(lowered: &str) -> bool {
    let sentence = last_sentence(lowered);
    // "Church, not today" and "Not today, church" speak to the room. "Not today, Satan" tells
    // someone off and goes on.
    let bare = |words: &[&str]| {
        words.len() <= 6
            && !words.iter().any(|word| {
                modal(word)
                    || speaker(word)
                    || CALL_VERBS.contains(word)
                    || AUX.contains(word)
                    || *word == "it"
                    || *word == "do"
                    || word.ends_with("n't")
            })
    };
    // A number before it names an item the deferral speaks of: "Romans 8:28, not today, turn
    // to Romans 8:38" puts off 8:28, not the order after it.
    let numbered = |word: &&str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let mut clauses = sentence.split([',', BREAK]).peekable();
    // A fragment break after a comma leaves an empty clause between the two.
    let mut heads = std::iter::from_fn(|| loop {
        let words = clause_words(clauses.next()?);
        if !words.is_empty() {
            // Whether the clause after it opens with an order: "In a moment, turn to". A
            // fragment break leaves an empty clause, which is skipped.
            clauses.peek()?;
            let next = clauses
                .clone()
                .map(clause_words)
                .find(|words| !words.is_empty());
            let order = next
                .and_then(|words| words.first().copied())
                .is_some_and(|word| CALL_VERBS.contains(&word) || matches!(word, "let" | "let's"));
            return Some((words, order));
        }
    });
    // Read clause by clause, so most sentences stop at the first: one with a verb in it.
    while let Some((words, order)) = heads.next() {
        if !bare(&words) {
            return false;
        }
        if let Some(at) = defers(&words) {
            // "In a moment, turn to Psalm 51:1" puts the time before an order that is for now.
            // Only the short waits: "in two weeks, turn to" puts the order off.
            let brief = words[at + 1..]
                .iter()
                .any(|word| matches!(word.trim_end_matches('s'), "moment" | "minute" | "while"));
            // "During the offering, let us sing" is for now, where "during the offering we will
            // sing" is a plan.
            if order && (words[at] == "in" && brief || words[at] == "during") {
                return false;
            }
            // "Later in life Paul wrote" tells a story: past three words the time phrase
            // needs a "the" or "next" to be a place in the calendar, as "tomorrow at the
            // youth service" is.
            let phrase = words.len() <= 3
                || words[1..]
                    .iter()
                    .any(|word| matches!(*word, "the" | "our" | "this" | "next"));
            let said_to_a_name = words.first() == Some(&"not")
                && heads
                    .next()
                    .is_some_and(|(next, _)| bare(&next) && !addressing(&next));
            return phrase && !said_to_a_name;
        }
        if words.iter().any(numbered) {
            return false;
        }
    }
    false
}

/// Whether the words before a statement call give a clock time ("at 6", "at five thirty") or a
/// weekday, so the call is part of an announcement. "At 2 Corinthians" and "at one more" are no
/// time, "Good Friday" is a feast, and a present-time word after the time ("today") says the
/// call is for now.
pub(crate) fn timed(words: &[&str]) -> bool {
    const BOOKS: &[&str] = &[
        "corinthians",
        "thessalonians",
        "timothy",
        "peter",
        "john",
        "kings",
        "samuel",
        "chronicles",
    ];
    let number = |word: &str| {
        word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
    };
    let clock = |at: usize| {
        words[at] == "at"
            && words
                .get(at + 1)
                .is_some_and(|word| *word != "one" && number(word))
            && !words.get(at + 2).is_some_and(|book| BOOKS.contains(book))
    };
    let weekday = |at: usize| {
        matches!(
            words[at],
            "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday"
        ) && !at
            .checked_sub(1)
            .is_some_and(|before| matches!(words[before], "good" | "ash" | "holy" | "maundy"))
    };
    let Some(last) = (0..words.len()).rfind(|&at| clock(at) || weekday(at)) else {
        return false;
    };
    // "At 6 today" and "at 4 pm today" name a later event, so a present word only cancels when
    // something else comes between it and the time: "on Friday we fasted, and today we read".
    let mut end = last + 1;
    if clock(last) {
        end += 1;
        while words
            .get(end)
            .is_some_and(|w| matches!(*w, "am" | "pm" | "o'clock" | "sharp"))
        {
            end += 1;
        }
    }
    let now = words[last..]
        .windows(2)
        .any(|pair| pair == ["this", "morning"])
        || (end + 1..words.len()).any(|at| matches!(words[at], "today" | "now"));
    !now
}

/// Where "we will", "we'll" or "we are going to" starts in the clause words.
pub(super) fn future_at(words: &[&str]) -> Option<usize> {
    (0..words.len()).find(|&at| {
        words[at] == "we'll"
            || words[at..].starts_with(&["we", "will"])
            || words[at..].starts_with(&["we", "shall"])
            || words[at..].starts_with(&["we", "are", "going"])
            || words[at..].starts_with(&["we're", "going"])
            || matches!(words[at], "i'll")
            || words[at..].starts_with(&["i", "will"])
    })
}

/// "Tonight at 7, we will sing": a time before "we will" announces what follows, whatever it is.
pub(crate) fn announces_later(said: &str) -> bool {
    let low = lowered(said);
    let words = clause_words(last_sentence(&low));
    future_at(&words).is_some_and(|at| timed(&words[..at]))
}

/// The sentence after the one that ends at the start of `rest`, when it opens by putting the
/// reading off: "But first", "Before we do", "Before that", "When we come back", "Once we get
/// back", "Later", "Not now", "After the offering". Any other sentence says nothing about the
/// item before it.
pub(super) fn next_deferral(rest: &str) -> Option<&str> {
    let rest = rest.trim_start_matches(|ch: char| !ch.is_alphanumeric());
    // Most sentences open another way, and one byte tells nearly all of them apart.
    let opener = rest.bytes().next().map(|byte| byte.to_ascii_lowercase());
    if !matches!(opener, Some(b'b' | b'w' | b'l' | b'n' | b'a' | b'o')) {
        return None;
    }
    let next = first_sentence(rest);
    let low = lowered(next);
    let words = clause_words(low.split([',', ';']).next().unwrap_or_default());
    let opens = match words.as_slice() {
        // The words after "but first," are in the next clause.
        ["but", "first"] => first_puts_off(&clause_words(&low)[2..]),
        ["but", "first", rest @ ..] => first_puts_off(rest),
        ["later", ..] => defers(&words) == Some(0) && !later_other_talk(&tokenize(&low)),
        ["not", "now", ..] => true,
        ["when" | "once", "we", "come" | "get", "back", ..] => !returns_to_god(&words[2..]),
        ["before", who, ..] => *who == "that" || speaker(who),
        ["after", rest @ ..] => service_part_after(rest, true),
        _ => false,
    };
    opens.then_some(next)
}

/// Where "after", "when", "once" or "as soon as" opens a clause about something that has to
/// happen first ("after we pray"), or names a part of the service ("when the choir finishes",
/// "after the choir"), and where "before we do" or "but first" says something comes before. The
/// reading waits on it. A clause with a call in it ("after we read it") is the reading itself,
/// a be or have verb ("after we were yet sinners") or a number is a quote, and a past verb
/// ("after we prayed for him") or a clause of its own after the event ("when the church gathers
/// God is there") is talk about something else.
fn event_at(words: &[&str]) -> Option<usize> {
    words.iter().enumerate().position(|(at, &word)| {
        let (word, tail) = match (word, &words[at + 1..]) {
            ("as", ["soon", "as", rest @ ..]) => ("once", rest),
            (word, tail) => (word, tail),
        };
        // "but first, let us pray" puts the item off whatever it goes on to say.
        if word == "first" {
            return at > 0 && words[at - 1] == "but" && first_puts_off(tail);
        }
        // "before we do", "but before we go into it" and "before that" say something comes
        // first, whatever the clause goes on to say. It opens the clause, or follows a link.
        if word == "before" {
            let opens = at == 0 || at == 1 && matches!(words[0], "but" | "and" | "so" | "now");
            let said = matches!(tail, ["that", ..]) || matches!(tail, [who, _, ..] if speaker(who));
            return opens && said;
        }
        // "when we come back" is later, whatever we will do then: "When we come back from lunch
        // we will read it".
        if matches!(
            (word, tail),
            ("when" | "once", ["we", "come" | "get", "back", ..])
        ) {
            return !returns_to_god(&tail[1..]);
        }
        // "When you get home" and "once we go home" are later, the service being over.
        if matches!(
            (word, tail),
            (
                "when" | "once" | "after",
                ["we" | "you" | "they" | "i", "get" | "go", "home", ..]
            )
        ) {
            return true;
        }
        // "sing" calls a hymn, so after it a verse is put off: "after we sing". "go out" is
        // people leaving, no call.
        let plain = !tail.iter().enumerate().any(|(next, word)| {
            let leaving =
                *word == "go" && matches!(tail.get(next + 1), Some(&("out" | "home" | "away")));
            calls(word) && *word != "sing" && !leaving
                || word.contains(|ch: char| ch.is_ascii_digit())
                || part_word(word)
        });
        plain
            && match (word, tail) {
                ("after" | "when" | "once", [who, verb, rest @ ..]) if speaker(who) => {
                    let be = matches!(
                        *verb,
                        "is" | "are"
                            | "am"
                            | "were"
                            | "be"
                            | "been"
                            | "have"
                            | "had"
                            | "has"
                            | "do"
                            | "did"
                            | "does"
                    );
                    // "once we are done praying" is the one be form that waits on something.
                    let done = matches!(*verb, "is" | "are" | "am")
                        && matches!(rest.first(), Some(&("done" | "through" | "finished")));
                    let rest = if done { &rest[1..] } else { rest };
                    (!be || done)
                        && !past(verb)
                        && !rest.iter().any(|word| past(word) || doer(word))
                }
                ("after" | "when" | "once", rest) => service_part_after(rest, false),
                _ => false,
            }
    })
}

/// Whether what follows "but first" puts the item off. "But first, notice the word so" is
/// still about the item, and "but first, let us pray" is not.
fn first_puts_off(tail: &[&str]) -> bool {
    !matches!(
        tail.first(),
        Some(&("notice" | "look" | "note" | "observe" | "see" | "consider" | "watch" | "mark"))
    )
}

/// "come back to the Lord", "get back to God" and "come back home" are a return of the heart or
/// of the prodigal, no wait for the service. `tail` starts at the verb.
fn returns_to_god(tail: &[&str]) -> bool {
    let [verb, "back", rest @ ..] = tail else {
        return false;
    };
    match rest {
        ["home", ..] => *verb == "come",
        ["to", "the" | "our" | "my" | "your", who, ..] | ["to", who, ..] => {
            matches!(
                *who,
                "lord" | "god" | "father" | "him" | "jesus" | "christ" | "me"
            )
        }
        _ => false,
    }
}

/// "verse" and "chapter" words, which say a verse number is coming.
fn part_word(word: &str) -> bool {
    matches!(word, "chapter" | "verse" | "verses")
}

/// "when we pray" and nothing else, followed by an order that is no plan of its own ("we will
/// read", "I'll"): the clause is a condition for the order, not a wait. Only a verb for what we
/// do again and again counts, so "when we leave" and "when we return" still put the order off.
fn bare_condition(head: &str, rest: &str) -> bool {
    let words = clause_words(head);
    let first = words
        .iter()
        .position(|word| !is_filler(word) && *word != "so");
    let Some(first) = first else { return false };
    let [when, who, verb] = words[first..] else {
        return false;
    };
    let next = clause_words(rest).first().copied();
    when == "when"
        && speaker(who)
        && matches!(
            verb,
            "pray"
                | "praise"
                | "worship"
                | "sing"
                | "give"
                | "fast"
                | "suffer"
                | "struggle"
                | "doubt"
                | "fear"
                | "fall"
                | "sin"
                | "fail"
                | "worry"
                | "grieve"
                | "mourn"
                | "forgive"
                | "obey"
                | "believe"
                | "trust"
                | "serve"
        )
        && next.is_some_and(|next| !speaker(next) && !modal(next))
}

/// Whether the sentence before an item opens with "after we pray," or "after the choir sings,":
/// what comes after the comma, an order too, waits on it. Pass [`lowered`] text.
pub(crate) fn opens_after_event(lowered: &str) -> bool {
    let sentence = last_sentence(lowered);
    // With a comma the order is its own clause: "After we pray, turn to". Without one the
    // clause runs on into it: "When the choir finishes we will read".
    let (head, comma) = match sentence.split_once([',', BREAK]) {
        Some((head, rest)) => {
            // A fragment break after the comma is no clause of its own: "After we pray," then
            // "turn to" reads as "After we pray, turn to".
            let rest = rest.trim_start();
            // "After we pray, God answers, so turn to": a clause of its own comes before the order.
            if rest.contains([',', BREAK]) || bare_condition(head, rest) {
                return false;
            }
            (head, true)
        }
        None => (sentence, false),
    };
    let words = clause_words(head);
    let first = words
        .iter()
        .position(|word| !is_filler(word) && *word != "so");
    first.is_some_and(|first| {
        let words = &words[first..];
        // "As soon as the choir is done" opens as "once" does.
        let soon = matches!(words, ["as", "soon", "as", ..]);
        if !soon && !matches!(words[0], "after" | "when" | "once") {
            return false;
        }
        if !comma {
            // The event ends where the next speaker or modal starts, after its own subject.
            let end = words
                .iter()
                .skip(2)
                .position(|word| speaker(word) || modal(word) || calls(word) && *word != "sing");
            // "When we sing hymn 72, all stand": the item is what the clause says we sing.
            if end.is_none() && words[0] == "when" && words.contains(&"sing") {
                return false;
            }
            return event_at(&words[..end.map_or(words.len(), |at| at + 2)]) == Some(0);
        }
        // "After we sing, turn to John 3:16" is the order itself, as "after we read it" is.
        // Coming back takes a few more words: "once we get back from the break".
        let coming_back = matches!(words, ["when" | "once", "we", "come" | "get", "back", ..]);
        event_at(words) == Some(0)
            && !words.contains(&"sing")
            && words.len() <= if coming_back { 8 } else { 6 } + if soon { 2 } else { 0 }
    })
}

/// "We will read John 3:16 later" and "John 3:16 we'll come to it later" defer the item, but
/// "Turn to John 3:16, and later we'll look at verse 17" defers the next one.
pub(super) fn defers_item(words: &[&str], comma: bool, quoted: bool) -> bool {
    if event_at(words).is_some() {
        return true;
    }
    let Some(at) = defers(words) else {
        return false;
    };
    let before = &words[..at];
    // "I can face tomorrow" is a lyric, so a bare "I" or "can" does not put the item off.
    // After a comma a modal alone is part of a quote: "which must shortly be done".
    let ours = before.iter().any(|word| {
        !comma && modal(word) && !matches!(*word, "can" | "could")
            || matches!(*word, "we" | "they" | "una" | "it")
    });
    let numbered = before
        .iter()
        .any(|word| word.contains(|ch: char| ch.is_ascii_digit()));
    // After a comma the deferral opens a clause of its own: "John 3:16, next Sunday" or "later in
    // the service". With a speaker, a modal or a call after it, as in "Turn to John 3:16, later
    // we'll look at verse 17", it defers the next one.
    let tail = &words[at..];
    let goes_on = tail
        .iter()
        .any(|word| modal(word) || speaker(word) || CALL_VERBS.contains(word) || *word == "it");
    // "next week we will study it": a speaker clause about "it" and no verse is the item put off.
    // "after we read it we will pray" is the reading itself, then a plan: when "after" or "when"
    // opens the clause and the words up to the next speaker hold a call, "it" is not the item put
    // off. "after we pray we will read it" is.
    let reads_now = matches!(tail[0], "after" | "when")
        && tail
            .iter()
            .skip(2)
            .position(|word| speaker(word))
            .is_some_and(|end| tail[1..end + 2].iter().any(|word| calls(word)));
    let about_it = comma
        && !reads_now
        && (tail.contains(&"it") || tail.contains(&"am"))
        && tail.iter().any(|word| speaker(word) || modal(word))
        && !tail
            .iter()
            .any(|word| word.contains(|ch: char| ch.is_ascii_digit()) || part_word(word));
    // A time phrase that opens the clause puts the item off, except when the next clause goes on
    // with a quote: "1 Corinthians 15:52, in a moment, in the twinkling of an eye".
    leads_in(before) && (!comma || !goes_on && !quoted || about_it) || ours && !numbered
}
