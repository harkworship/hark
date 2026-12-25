//! Whether the words before an item say it is not called for now.

use super::after_item::read_after;
use super::clauses::{
    clause, clause_spans, clause_words, hangs, modal, pauses, pidgin_verb, says_no_in, subject,
    thinks, CALL_VERBS,
};
use super::later::{defers, future_at, next_deferral, opens_after_event, opens_deferred, timed};
use super::numbers::parse_spoken_number;
use super::tokens::{is_filler, lowered};
use crate::direct::past_talk::TIMES;
use crate::direct::sentences::{first_sentence, last_sentence};

/// Whether the negation in the clause before an item governs the call for it. The call is
/// the last of `CALL_VERBS` with a few words before the item. A statement call ("we will
/// sing", "we read", "going to turn to") is cancelled by any negation in the clause: "I don't
/// think we read John 3:16". An order ("turn to", "let's sing") and a bare item are not, since
/// they are said after other talk: "Don't be afraid, turn to Isaiah 41:10". Whether the call
/// is a statement is read from after the last pause. An order is cancelled by a negation just
/// before it or on it ("let's not", "make we no sing") or after it ("sing not hymn 72"), and
/// a bare item by one with no pause before it, as in "not hymn 72" and "I shall not want,
/// Psalm 23:1". A "no" before a comma or a number is a correction ("John 3 16 no, I mean 17").
/// A fragment break before a bare item is a pause only when `bare`: "Lean not" / "Proverbs 3:5"
/// quotes, where a hymn word ends its clause, so "we won't have" / "time for hymn" is one.
/// "Next week we read" with no pause before the call defers it. He, she or they before a call
/// is talk about someone else.
pub(crate) fn negated_clause(clause: &str, bare: bool) -> bool {
    // "Do not even sing" says the same without "even".
    let kept = |word: &&str| !matches!(*word, "ever" | "again" | "even") && !is_filler(word);
    let spans = clause_spans(clause);
    let (comma_at, pause_at) = pauses(clause, &spans);
    let spans: Vec<(usize, &str)> = spans.into_iter().filter(|(_, word)| kept(word)).collect();
    let words: Vec<&str> = spans.iter().map(|&(_, word)| word).collect();
    let count = |end: usize| spans.partition_point(|&(at, _)| at < end);
    let (comma, pause) = (count(comma_at), count(pause_at));
    let call = words.iter().rposition(|word| CALL_VERBS.contains(word));
    // A break after the call is no pause before it: "Later we'll read" / "John 3:16".
    let from = if call.is_some_and(|at| pause > at) {
        comma
    } else {
        pause
    };
    // "We go read am later, John 3:16": the deferral sits between the call and the pause.
    let put_off = call.is_some_and(|at| pause > at && defers(&words[at..pause]).is_some());
    if put_off || defers(&words[from..]).is_some() {
        return true;
    }
    let lead = call.map_or(&words[..0], |at| &words[comma.min(at)..at]);
    // A call that starts its clause, after a pause or a comma round "uh", is an order and the
    // talk before it is not about it: "Chale, no worry, turn to". A pronoun before it is a
    // subject cut by an "uh" ("we, uh, read").
    let last_comma = clause.rfind(',').map_or(0, |at| count(at + 1));
    let starts = call.filter(|&at| {
        at > 0
            && at == pause.max(last_comma)
            && !(hangs(words[at - 1]) || pidgin_verb(words[at - 1]))
            && !words[..at].iter().any(|word| thinks(word))
    });
    let near = &lead[lead.len().saturating_sub(4)..];
    let statement = lead.last() == Some(&"to")
        || near.iter().any(|word| modal(word))
        || near.windows(2).any(|pair| pair == ["going", "to"]);
    if statement {
        // "Prayer meeting is at 6, and we will read": an announcement's time carries on.
        let announced = call.is_some_and(|at| timed(&words[..at]));
        return announced || says_no_in(&words);
    }
    if let Some(at) = starts {
        return says_no_in(&words[at - 1..]);
    }
    // A bare subject ("we read") only answers for the talk after the last pause, which a
    // fragment break is too: "Don't be shy" / "we read John 3:16".
    if let Some(who) = subject(lead) {
        return says_no_in(&words[from..]) || matches!(who, "he" | "she" | "they");
    }
    // "Tonight at 7, we will study Daniel 3:17": whatever the verb, the time carries on.
    if call.is_none() && future_at(&words).is_some_and(|at| timed(&words[..at])) {
        return true;
    }
    let Some(at) = call.filter(|&at| words.len() - at <= 6) else {
        // Before a bare verse a "no" is part of a quote ("there is no condemnation" / "verse 2")
        // unless a verb follows it: "e no be John 3:16".
        let tail = &words[if bare { pause } else { comma }..];
        let verb =
            |next: &&str| matches!(*next, "go" | "fit" | "be" | "one") || CALL_VERBS.contains(next);
        let quote = |at: usize| bare && tail[at] == "no" && !tail.get(at + 1).is_some_and(verb);
        let tail: Vec<&str> = (0..tail.len())
            .filter(|&at| !quote(at))
            .map(|at| tail[at])
            .collect();
        return says_no_in(&tail);
    };
    says_no_in(&words[(at + 1).saturating_sub(3)..=at]) || says_no_in(&words[at + 1..])
}

/// The order a comma starts at the end of `before`, in lowercase: "turn to" in "As we said last
/// week, turn to". It is its own clause, so talk before the comma is not about it.
pub(crate) fn order_after_comma(before: &str) -> Option<String> {
    let low = lowered(before);
    let sentence = last_sentence(&low);
    let tail = &sentence[sentence.rfind(',')? + 1..];
    let words = clause_words(tail);
    let at = words.iter().rposition(|word| CALL_VERBS.contains(word))?;
    let lead = &words[..at];
    let statement = lead.last() == Some(&"to") || lead.iter().any(|word| modal(word));
    (!statement && subject(lead).is_none()).then(|| tail.to_string())
}

/// [`negated_clause`] for the clause `before` ends.
pub(crate) fn negated(before: &str) -> bool {
    let low = lowered(before);
    opens_deferred(&low) || opens_after_event(&low) || negated_clause(clause(&low), true)
}

/// Whether a leave or hold verb and "for now" put an item off: "Leave John 3:16 for now", "Let us
/// hold on to Psalm 23 for now", or, with the verb after the item, "Romans 8:28, make we leave
/// am for now". Pass the text before and after it.
pub(crate) fn leaves_for_now(before: &str, after: &str) -> bool {
    const VERBS: &[&str] = &["leave", "hold", "park", "drop", "shelve", "skip", "stop"];
    // Nearly every reference has no "for now" after it, so look before reading anything. A
    // plain "now" is no filter, since sermons are full of "know".
    if !after
        .as_bytes()
        .windows(7)
        .any(|run| run.eq_ignore_ascii_case(b"for now"))
    {
        return false;
    }
    let low = lowered(before);
    let words = clause_words(clause(&low));
    // The verb must take the item: "drop everything and read John 3:16 for now" is an order.
    let taken = words
        .iter()
        .rev()
        .take_while(|word| matches!(**word, "on" | "to" | "aside"));
    let verb = words
        .len()
        .checked_sub(taken.count() + 1)
        .is_some_and(|at| VERBS.contains(&words[at]));
    read_after(after, |words, _, _| {
        if words.starts_with(&["for", "now"]) {
            verb
        } else {
            words.windows(2).any(|pair| pair == ["for", "now"])
                && words.iter().any(|word| VERBS.contains(word))
        }
    })
}

/// Whether the open sentence before a verse asks about it: "Do you know John 3:16?", "Have you
/// read Romans 8:28?". Only a question that ends on the verse counts, and not an order put as
/// one ("Can you turn to", "Are you ready to turn to"). `after` is the text after the book.
pub(crate) fn asks_about(before: &str, after: &str) -> bool {
    // Most references have no question after them.
    if !after.contains('?') {
        return false;
    }
    let sentence = first_sentence(after);
    if !after[sentence.len()..].starts_with('?') {
        return false;
    }
    // "What does John 3:16 say? Let us read it.": an order that follows the question and points
    // at the verse puts it up now, unless it is put off too.
    let rest = after[sentence.len() + 1..].trim_start();
    let order = first_sentence(rest);
    let later = next_deferral(&rest[order.len()..]).is_some();
    let rest = lowered(order);
    let next = clause_words(&rest);
    let orders = matches!(
        next.as_slice(),
        ["let", "us" | "me", ..] | ["let's" | "make" | "read" | "turn" | "open", ..]
    );
    if orders && defers(&next).is_none() && !later {
        return false;
    }
    let low = lowered(last_sentence(before));
    // "Church, do you know": the clause after the last comma is the question.
    let words = clause_words(low.rsplit(',').next().unwrap_or_default());
    let opens = match words.as_slice() {
        // "Who wrote", "Who can tell me what". A check-in ("Who has found") has its words below.
        // A bare "You know John 3:16?" asks as "Do you know" does, and so does "Wetin".
        ["who", _, ..]
        | ["how", "many", "of", "you", ..]
        | ["you", "know" | "knew" | "remember", ..]
        | ["wetin", ..] => true,
        // Pidgin "Una know", "Una don read".
        ["una", next, ..] => matches!(*next, "know" | "don" | "remember"),
        [first, ..] => matches!(
            *first,
            "do" | "did"
                | "does"
                | "have"
                | "has"
                | "had"
                | "remember"
                | "is"
                | "was"
                | "are"
                | "were"
                | "what"
        ),
        [] => false,
    };
    // "Who can tell me what John 3:16 says?" asks; "Can you turn to" and "Who can read" order.
    let tells = words.first() == Some(&"who")
        && words.iter().any(|word| {
            matches!(
                *word,
                "tell" | "say" | "recite" | "quote" | "explain" | "name" | "remember"
            )
        });
    let order = words.iter().enumerate().any(|(at, word)| {
        let modal = matches!(
            *word,
            "can" | "could" | "will" | "would" | "shall" | "should"
        );
        let said = matches!(
            *word,
            "ready" | "want" | "wants" | "like" | "mind" | "please" | "let" | "let's"
                // Check-ins: "Have you all found John 3:16?", "Is everyone at Romans 8:28?"
                | "found" | "find" | "got" | "get" | "at" | "there" | "on" | "with" | "all"
                | "everyone" | "everybody"
        );
        modal && !tells
            || said
            || *word == "to"
                && words
                    .get(at + 1)
                    .is_some_and(|next| CALL_VERBS.contains(next))
    });
    opens && !order
}

/// Whether the last word before a verse says someone loved it: "My grandmother loved Psalm
/// 23:1". "God so loved the world" is the verse itself.
pub(crate) fn loved_before(before: &str) -> bool {
    let mut words = before.trim_end().rsplit(' ');
    let last = words.next().unwrap_or_default();
    ["loved", "liked", "cherished"]
        .iter()
        .any(|word| last.eq_ignore_ascii_case(word))
        && !words
            .next()
            .is_some_and(|prev| prev.eq_ignore_ascii_case("so"))
}

/// Whether the order before a verse or hymn is one somebody else was given, or a habit: "I told
/// him to read", "He said read", "I had to read", "Go home and read". "The pastor asked us to turn
/// to" and "I've asked Sister Ama to read" are the service itself, so they stay orders.
pub(crate) fn told_to_others(before: &str) -> bool {
    let low = lowered(before);
    let clause = clause(&low);
    let words = clause_words(clause);
    // "He enjoys singing hymn 15".
    if words.windows(2).any(|pair| {
        matches!(
            pair[0],
            "likes" | "loves" | "enjoys" | "enjoyed" | "prefers"
        ) && matches!(pair[1], "singing" | "reading")
    }) {
        return true;
    }
    let Some(call) = words.iter().rposition(|word| CALL_VERBS.contains(word)) else {
        return false;
    };
    let (lead, verb) = (&words[..call], words[call]);
    habit_or_story(lead, verb).unwrap_or_else(|| order_to_others(clause, lead, verb))
}

/// Whether the words before a call are a habit or somebody's story, for those that settle it:
/// "I had to", "She likes to", "We always", "He said to them". `None` leaves it to the rest.
fn habit_or_story(lead: &[&str], verb: &str) -> Option<bool> {
    const OTHERS: &[&str] = &["he", "she", "they", "god", "lord", "angel", "jesus"];
    let to = lead.strip_suffix(&["to"]);
    match lead {
        [.., "had", "to"] | [.., "go", "home", "and"] | [.., "people" | "they" | "he" | "she"]
            // "Let all the people sing" asks the room.
            if matches!(verb, "read" | "sing") => return Some(!lead.contains(&"let")),
        [.., who, "should" | "must"] if verb == "read" => {
            return Some(!matches!(*who, "we" | "i"));
        }
        [.., "said", "to", "him" | "her" | "them"] | [.., "said", "to", "my", _] => {
            return Some(true);
        }
        _ => {}
    }
    if let Some([rest @ .., "like" | "love" | "enjoy" | "prefer"]) = to {
        // "We would like to read" is a call.
        let would = rest.iter().rev().take(3).any(|word| modal(word));
        return Some(!would);
    }
    // "She likes to read" and "We always sing" are habits. "Let us always read" is an order.
    if let Some([.., "likes" | "loves" | "enjoys" | "prefers"]) = to {
        return Some(true);
    }
    if let [.., who, "always" | "often" | "usually" | "sometimes"] = lead {
        return Some(matches!(
            *who,
            "i" | "we" | "they" | "he" | "she" | "people"
        ));
    }
    if every_day(lead) {
        return Some(true);
    }
    match to.unwrap_or(lead) {
        [.., who, "said" | "says"] => Some(OTHERS.contains(who)),
        _ => None,
    }
}

/// Whether a "told" or "asks" in `lead` gives the order that follows to somebody else: "I told
/// him to", but not "I told you all to" or "Pastor asked us to".
fn order_to_others(clause: &str, lead: &[&str], verb: &str) -> bool {
    const TOLD: &[&str] = &[
        "told",
        "asked",
        "advised",
        "urged",
        "begged",
        "encouraged",
        "instructed",
        "commanded",
        "reminded",
        "taught",
        "made",
    ];
    const TELL: &[&str] = &[
        "tell",
        "tells",
        "ask",
        "asks",
        "advise",
        "advises",
        "encourage",
        "encourages",
        "urge",
    ];
    const OFTEN: &[&str] = &[
        "i", "we", "they", "he", "she", "always", "often", "usually", "would", "used", "people",
    ];
    // Said to the room, so the order is the room's.
    const ROOM: &[&str] = &[
        "you",
        "your",
        "everybody",
        "everyone",
        "all",
        "church",
        "congregation",
        "choir",
        "saints",
    ];
    // Another clause starts, with its own order: "I told him to wait and now let us turn to".
    const AFRESH: &[&str] = &["let", "let's", "please", "now", "so", "i", "we", "today"];
    let Some(at) = lead
        .iter()
        .rposition(|word| TOLD.contains(word) || TELL.contains(word))
    else {
        return false;
    };
    let (who, told, rest) = (&lead[..at], lead[at], &lead[at + 1..]);
    let object = &rest[..rest
        .iter()
        .position(|word| *word == "to")
        .unwrap_or(rest.len())];
    // "I told him, read": the comma starts what was said, where the one in "I told him to wait,
    // turn to" starts another order.
    let quoted = object.len() == rest.len();
    let split = clause.rsplit_once(',').is_some_and(|(_, tail)| {
        clause_words(tail)
            .iter()
            .any(|word| CALL_VERBS.contains(word))
    });
    if object.is_empty()
        || object.iter().any(|word| ROOM.contains(word))
        || rest.iter().any(|word| AFRESH.contains(word))
        || split && !quoted
        // "He made me read", but "I made a mistake, turn to" and "God made me glad, turn to".
        || quoted && split == (told == "made")
        || told == "made" && !matches!(verb, "read" | "sing")
    {
        return false;
    }
    if TELL.contains(&told) {
        return who.last().is_some_and(|word| OFTEN.contains(word));
    }
    !asked_for_the_service(who, told, object)
}

/// "I've asked Sister Ama to read" and "The pastor asked us to turn to" are the service itself.
fn asked_for_the_service(who: &[&str], told: &str, object: &[&str]) -> bool {
    const LEADERS: &[&str] = &[
        "pastor",
        "reverend",
        "rev",
        "bishop",
        "prophet",
        "minister",
        "elder",
        "deacon",
        "apostle",
        "evangelist",
        "osofo",
        "papa",
        "daddy",
        "mc",
        "leader",
    ];
    const NAMED: &[&str] = &["brother", "bro", "sister", "sis", "auntie", "uncle", "mama"];
    let named = |word: &&str| LEADERS.contains(word) || NAMED.contains(word);
    let leader = who.iter().any(|word| LEADERS.contains(word)) && !who.contains(&"my");
    let just = told == "asked"
        && (object.first().is_some_and(named)
            || who
                .iter()
                .any(|word| matches!(*word, "have" | "has") || word.ends_with("'ve")));
    let to_us = leader && object.iter().any(|word| matches!(*word, "us" | "me"));
    just || to_us
}

/// Whether `lead`, the words before "read" or "sing", tells of a habit: "every morning I", "each
/// Sunday in our house we". "Every day, and today we" is about today, so only a word or three may
/// stand between, and none that joins on another clause.
fn every_day(lead: &[&str]) -> bool {
    const AFRESH: &[&str] = &[
        "and", "but", "so", "now", "today", "tonight", "this", "then", "let",
    ];
    let Some((who, rest)) = lead.split_last() else {
        return false;
    };
    let time = |word: &str| {
        TIMES.contains(&word)
            || matches!(
                word,
                "day" | "morning" | "evening" | "afternoon" | "sabbath"
            )
    };
    matches!(*who, "i" | "we" | "they" | "he" | "she" | "people")
        && (0..rest.len()).rev().take(6).any(|at| {
            let after = &rest[at + 1..];
            let after = after.strip_prefix(&["single"]).unwrap_or(after);
            matches!(rest[at], "every" | "each")
                && after.first().is_some_and(|word| time(word))
                && !after.iter().any(|word| AFRESH.contains(word))
        })
}

/// Whether an item sits in a list of what is done in a service: "We sing hymn 1, hymn 2, we pray,
/// we go home". Nobody is asked to open it now.
pub(crate) fn lists_what_is_done(before: &str, after: &str) -> bool {
    const DONE: &[&str] = &[
        "pray", "preach", "worship", "praise", "dance", "clap", "close", "leave", "sleep", "eat",
    ];
    // Nearly every item has no ", we" after it, so look there before reading anything. A verse
    // has its own numbers in front of the comma.
    let Some((item, next)) = after.split_once(',') else {
        return false;
    };
    let numbers = item.split(|ch: char| !ch.is_alphanumeric()).all(|word| {
        word.bytes().all(|byte| byte.is_ascii_digit())
            || matches!(word, "chapter" | "verse" | "verses" | "to" | "and")
            || parse_spoken_number(word).is_some()
    });
    let mut next = next.split_whitespace().map(|word| {
        word.trim_matches(|ch: char| !ch.is_alphanumeric())
            .to_lowercase()
    });
    if !numbers
        || !next
            .next()
            .is_some_and(|who| matches!(who.as_str(), "i" | "we" | "they"))
    {
        return false;
    }
    let done = match (next.next().as_deref(), next.next().as_deref()) {
        (Some("go"), Some(place)) => place == "home",
        (Some("do"), Some(what)) => matches!(what, "praise" | "praises" | "worship" | "prayers"),
        (Some(verb), _) => DONE.contains(&verb),
        _ => false,
    };
    let low = lowered(before);
    done && matches!(
        clause_words(clause(&low))[..],
        ["i" | "we" | "they", "sing" | "read", ..]
    )
}
