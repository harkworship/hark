//! A hymn word with the words round it: a number now, one still to come, or only talk.

use super::counts::plural_after;
use super::cue_scan::Named;
use super::cueless::leads_in;
use super::number_fixes::retracts;
use super::numbers::{
    hymn_number_at, hymn_number_from, hymn_value, is_grouped_number, later_numbers, number_after_call,
    number_follows, past_source, read_pending_number, with_and_tens,
};
use super::pending::PendingKind;
use super::take_backs::{call_to_sing, hedge_follows};
use super::words::{last_words, names_a_book};
use crate::direct::parser::{
    among as is_any, explained_gap, order_after_comma, parse_spoken_number, puts_off, tokenize,
    Kind, PutOff, Token, GAP_WORDS,
};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::last_sentence;

/// "Sang" or "remember" just before a hymn word is another service, dated or not.
pub(super) const SUNG: &[&str] = &[
    "sang",
    "sung",
    "had",
    "did",
    "was",
    "were",
    "remember",
    "practised",
    "practiced",
    "yesterday",
    "loved",
    "wrote",
];

/// Whether a number comes straight before the hymn word of the call at `call`, as "Three hymn 15"
/// heard for "Twi hymn 15". The word was misheard, so which hymnal is meant is in doubt.
pub(super) fn misheard_hymnal(tokens: &[Token<'_>], call: Option<usize>) -> bool {
    let Some(call) = call else { return false };
    let hymn = |at: usize| tokens[at].is_any(&["hymn", "hymnal"]);
    let word = match call.checked_sub(1) {
        Some(at) if hymn(at) => at,
        Some(at) if at > 0 && tokens[at].is_word("number") && hymn(at - 1) => at - 1,
        _ => return false,
    };
    word.checked_sub(1).is_some_and(|at| tokens[at].is_number())
}

/// [`misheard_hymnal`] with the pause after the misheard word: "Three" or "Let us sing three",
/// then "hymn 15." A number with a word of its own ("Hymn 120", "Psalm 23") is another call, and
/// so is one with a stop after it.
pub(super) fn misheard_before(before: &str, tokens: &[Token<'_>]) -> bool {
    if !tokens
        .first()
        .is_some_and(|token| token.is_any(&["hymn", "hymnal"]))
    {
        return false;
    }
    match &tokenize(before)[..] {
        [number] => number.is_number(),
        [.., lead, number] => number.is_number() && lead.is_any(&["sing", "singing"]),
        [] => false,
    }
}

/// "Hymn 34 is one of my favourites" describes a hymn rather than calling it.
const TALK_AFTER_NUMBER: &[&str] = &["is", "was", "has", "had", "would", "were", "every"];

/// "That old hymn." talks about a hymn, so no number is coming.
const NOT_A_CALL: &[&str] = &[
    "a",
    "an",
    "that",
    "this",
    "old",
    "favourite",
    "favorite",
    "every",
    "each",
    "new",
    "same",
    "whole",
    "beautiful",
    "great",
];

/// Words before "the hymn" that talk about it, as in "about the hymn". "For" is
/// talk too, unless a call word comes with it, as in "stand for the hymn".
const TALK_BEFORE: &[&str] = &["about", "thank", "thanks"];

pub(super) const HYMN_WORDS: &[&str] = &[
    "the", "this", "our", "opening", "closing", "next", "last", "first", "final",
];

/// Words that can follow a hymn word that is still waiting for its number,
/// as in "the next hymn will be" or "turn to hymn". "The hymn writer said" is
/// talk about a hymn.
const CALL_TAIL: &[&str] = &[
    "is", "will", "be", "number", "no", "to", "at", "the", "your", "our", "please", "today",
    "this", "morning", "evening", "now", "everyone", "we", "are", "going", "sing", "let", "us",
    "let's", "let’s", "all", "and", "turn", "open", "in", "book", "books", "next", "for", "of",
    "from", "taken", "comes", "coming", "on", "page", "day", "ready", "out", "um", "uh",
    "er", "ah", "erm", "hmm",
];

/// A call word before a hymn word means a number after it is a call.
pub(super) const CALL_WORDS: &[&str] = &[
    "sing", "singing", "turn", "open", "take", "stand", "rise", "next", "opening", "closing",
];

/// The hymn number right after a cue. "Turn to him 2 things" is a sermon, so
/// after a word that only sounds like "hymn" the number has to stand alone.
fn number_after_cue(tail: &[Token], text: &str, homophone: bool, called: bool) -> Option<i32> {
    if homophone {
        return read_pending_number(tail, text);
    }
    let (number, end) = hymn_number_at(tail, text)?;
    let talk = tail
        .get(end)
        .is_some_and(|token| token.is_any(TALK_AFTER_NUMBER));
    // "open your hymnals to 2 Corinthians" is a book.
    let book = tail[..end]
        .last()
        .is_some_and(|token| names_a_book(&text[token.start..]));
    // "the hymn 3 deacons will come" counts people, where a call word before
    // the hymn word makes it a call.
    let count = !called && plural_after(tail, end, text);
    (!talk && !book && !count).then_some(number)
}

/// A hymn word with `before` in front of it: a number now, a hold for one
/// in the next fragment, or nothing.
pub(super) fn hymn_word(
    before: &str,
    (text, tail): (&str, &[Token]),
    (homophone, book, books): (bool, bool, bool),
    named: &mut Named,
) {
    // "last week we sang hymn 220" is about another service, and
    // "my favourite hymn is 245" talks about one.
    let favourite = |word: &str| is_any(word, &["favourite", "favorite"]);
    // Only the clause the hymn word is in: "it was time, sing hymn 72" is a call.
    let order = order_after_comma(before);
    let said = order.as_deref().unwrap_or_else(|| last_sentence(before));
    if last_words(said, 4).any(|word| is_any(word, SUNG)) || last_words(before, 1).any(favourite) {
        return;
    }
    // "not hymn ten, it's hymn eleven" takes the number back, and so does a hymn
    // said "instead of" or "rather than" another.
    let mut last = last_words(before, 2);
    let (now, earlier) = (
        last.next().unwrap_or_default(),
        last.next().unwrap_or_default(),
    );
    if now.eq_ignore_ascii_case("not")
        || now.eq_ignore_ascii_case("of") && earlier.eq_ignore_ascii_case("instead")
        || now.eq_ignore_ascii_case("than") && earlier.eq_ignore_ascii_case("rather")
    {
        return;
    }
    let called = last_words(before, 6).any(|word| is_any(word, CALL_WORDS));
    if let Some(number) = number_after_cue(tail, text, homophone, called) {
        let end = hymn_number_at(tail, text).map(|(_, end)| end);
        // "Hymn 72, not 72, 73" takes 72 back and names 73.
        let number = end
            .and_then(|end| hymn_value(&tail[end..], retracts(&tail[end..], number)?))
            .map_or(number, |(other, _)| other);
        let end = end.unwrap_or(0);
        // "Hymn 45 verse 3 says it so well" quotes the hymn. A card keeps it one press away.
        if opens_in_hymn(before)
            || quotes_a_verse(&tail[end..]) && (!called || only_supposed(before))
        {
            named.joined.push(number);
            return;
        }
        // "hymn 120, let me check, hymn 121": the first was only a thought.
        if !homophone
            && !named.numbers.is_empty()
            && !named.numbers.contains(&number)
            && unconnected(before)
        {
            named.numbers.clear();
            named.joined.clear();
        }
        if !named.numbers.contains(&number) {
            named.numbers.push(number);
        }
        if !homophone {
            let mut later = later_numbers(tail, text, end, number).0;
            // "Hymn 300, and 20" is the one number 320, so 20 is no second hymn.
            let sum = end
                .checked_sub(1)
                .map_or(number, |at| with_and_tens(tail, at, number).0);
            later.retain(|&other| other != sum - number);
            named.joined.extend(later);
        }
    } else if let Some((number, page)) =
        number_before_hymn_books(before, tail, book).or_else(|| {
            let number = number_after_frame(tail, text, called).or_else(|| {
                let opened = (book || books) && opens_the_books(before);
                number_after_books(tail, text).filter(|_| opened)
            });
            Some((number.filter(|_| !homophone)?, false))
        })
    {
        // "Hymn 12 on page 250 in your hymnals" already has its number.
        let known = page && !(named.numbers.is_empty() && named.joined.is_empty());
        let found = if page {
            &mut named.joined
        } else {
            &mut named.numbers
        };
        if !known && !found.contains(&number) {
            found.push(number);
        }
    } else if let Some((number, _)) = hymn_number_from(tail, text, 0).filter(|&(_, end)| {
        // "Hymn 72, hold on." is put off: a card, where a take-back shows nothing.
        hedge_follows(tail, end) && puts_off(&tail[end..]) == Some(PutOff::Wait)
    }) {
        named.joined.push(number);
    } else if !hymn_is_talked_of(before)
        && !call_to_sing(before, "").1
        && !points_back(before, "", true)
        && !talks_about(before, called)
        && calls_for_number(tail)
        && (!books || opens_the_books(before))
    {
        // "that old hymn." waits for nothing.
        named.hold = Some(hymn_hold(before, named.hold.as_ref()));
        named.carry.clear();
    }
}

/// Whether the words after a hymn number tell what it or one of its verses says: "verse 3
/// says" or ", it says". "Hymn 200, the one that says" names the hymn and quotes nothing.
fn quotes_a_verse(after: &[Token<'_>]) -> bool {
    const SAYS: &[&str] = &["says", "said", "tells", "talks", "speaks", "reminds"];
    let mut at = after
        .iter()
        .take_while(|token| token.kind == Kind::Comma)
        .count();
    let is = |at: usize, words: &[&str]| after.get(at).is_some_and(|token| token.is_any(words));
    let verse = is(at, &["verse", "stanza"]) && after.get(at + 1).is_some_and(Token::is_number);
    if verse {
        at += 2;
        if is(at, SAYS) || is(at, &["is", "was", "has"]) {
            return true;
        }
        at += usize::from(after.get(at).is_some_and(|token| token.kind == Kind::Comma));
    }
    at += usize::from(is(at, &["and", "where", "as"]));
    if is(at, &["the"]) {
        at += 1;
        is(
            at,
            &[
                "writer",
                "author",
                "hymn",
                "hymnist",
                "songwriter",
                "composer",
                "poet",
            ],
        ) && is(at + 1, SAYS)
    } else {
        is(at, &["it", "he", "she", "they"]) && (is(at + 1, SAYS) || is(at + 1, &["say"]))
    }
}

/// Whether `before` opens its sentence with "in", so "In hymn 200 the writer says" is talk.
fn opens_in_hymn(before: &str) -> bool {
    let mut words = last_words(last_sentence(before), 4);
    words.next().is_some_and(|word| is_any(word, &["in"]))
        && words
            .all(|word| word.is_empty() || is_any(word, &["and", "now", "as", "like", "but", "so"]))
}

/// Whether "if you turn to" or "when you open to" ends `before`, which asks nobody to turn.
fn only_supposed(before: &str) -> bool {
    let said = last_sentence(before).to_ascii_lowercase();
    said.contains("if you ") || said.contains("when you ")
}

/// "Song number 145." or "Song 145." in a clause of its own, as a call names a hymn by its
/// number. The flag says the room was called too, as in "Take your song books, song number
/// 145." or "Song number 145, let's stand." With no call, or under 10, the number may be a place
/// on a list, so it is a card.
pub(super) fn song_number(before: &str, tail: &[Token<'_>], text: &str) -> Option<(i32, bool)> {
    const LEADS: &[&str] = &[
        "please",
        "now",
        "okay",
        "ok",
        "alright",
        "and",
        "so",
        "then",
        "let",
        "let's",
        "let’s",
        "us",
        "we",
        "we'll",
        "we’ll",
        "will",
        "to",
        "do",
        "have",
        "with",
        "all",
        "everybody",
        "everyone",
        "church",
    ];
    const ENDS: &[&str] = &[
        "please",
        "now",
        "today",
        "tonight",
        "together",
        "everyone",
        "everybody",
    ];
    let labelled = tail.first()?.is_any(&["number", "no"]);
    if !labelled && !tail[0].is_number() {
        return None;
    }
    let (number, end) = hymn_number_at(tail, text)?;
    let clause = before
        .rsplit(['.', '?', '!', ',', ';', ':'])
        .next()
        .unwrap_or_default();
    let plain = clause
        .split_whitespace()
        .all(|word| is_any(word, LEADS) || is_any(word, CALL_WORDS));
    let rest = &tail[end..];
    let stops = |token: &Token<'_>| matches!(token.kind, Kind::Stop | Kind::Comma);
    let ends = rest
        .iter()
        .take_while(|token| !stops(token))
        .all(|token| token.is_any(ENDS))
        || rest
            .first()
            .is_some_and(|token| leads_in(&text[token.start..]));
    let listed =
        rest.first().is_some_and(|token| token.kind == Kind::Comma) && number_follows(&rest[1..]);
    if !plain || !ends || listed || !labelled && number < 10 {
        return None;
    }
    let after = rest
        .iter()
        .find(|token| stops(token))
        .map_or("", |stop| &text[stop.start + 1..]);
    let after = after.split(['.', '?', '!']).next().unwrap_or_default();
    let called = last_words(before, 6).any(|word| is_any(word, CALL_WORDS)) || leads_in(after);
    Some((number, called && number >= 10))
}

/// The words between two numbers without the ones that finish the first call, so "hymn 300
/// first and then hymn 301" and "hymn 300 please and hymn 301" call for both.
pub(super) fn past_call_words<'a, 'b>(gap: &'a [Token<'b>]) -> &'a [Token<'b>] {
    let call = |token: &&Token<'_>| {
        token.kind == Kind::Comma || token.is_any(&["first", "now", "please", "today", "tonight"])
    };
    &gap[gap.iter().take_while(call).count()..]
}

/// Whether `before` ends on a hymn number and then a few words that only
/// aside, as in "hymn 120, let me check,". A connector or a full stop does not
/// count: those say how two calls join, or that the first was complete.
fn unconnected(before: &str) -> bool {
    let tokens = tokenize(before);
    let Some(last) = tokens
        .iter()
        .rposition(|token| matches!(token.kind, Kind::Number(_)))
    else {
        return false;
    };
    let gap = past_call_words(&tokens[last + 1..]);
    let words = gap
        .iter()
        .filter(|token| matches!(token.kind, Kind::Word(_)))
        .count();
    (1..=GAP_WORDS).contains(&words)
        && !gap.iter().any(|token| token.kind == Kind::Stop)
        && !explained_gap(gap, false)
}

/// Whether "thank God for the hymn" or "about the hymn" ends `before`.
fn talks_about(before: &str, called: bool) -> bool {
    last_words(before, 4)
        .find(|word| !is_any(word, HYMN_WORDS))
        .is_some_and(|word| is_any(word, TALK_BEFORE) || is_any(word, &["for"]) && !called)
}

/// "Number 12 in your hymn books" or "turn to 530 in the Ga hymnal": the number comes
/// first and the hymn word after it. `tail` holds at most "books", or the end of the clause
/// when the hymn word is itself a book (`book`), as in "in your hymnals." A name of up to
/// two words may stand before the hymn word. The flag says the number was a page's, which is
/// rarely the hymn's own number, so it can only be a card.
fn number_before_hymn_books(before: &str, tail: &[Token], book: bool) -> Option<(i32, bool)> {
    let ends = match tail.first() {
        None => book,
        Some(token) if token.is_any(&["book", "books"]) => true,
        Some(token) => {
            book && (matches!(token.kind, Kind::Stop | Kind::Comma) || token.is_word("please"))
        }
    };
    if !ends {
        return None;
    }
    let words: Vec<&str> = last_words(before, 7).collect();
    let your = words
        .iter()
        .take(3)
        .position(|word| is_any(word, &["your", "our", "the", "my"]))?;
    let name = words[..your]
        .iter()
        .all(|word| word.chars().all(char::is_alphabetic));
    let (within, said, lead) = (
        words.get(your + 1)?,
        words.get(your + 2)?,
        words.get(your + 3)?,
    );
    let number = said
        .parse::<i32>()
        .ok()
        .or_else(|| parse_spoken_number(said))
        .filter(|number| (1..=999).contains(number))?;
    // "Turn to 530 in your hymnals", where "from 3 to 40 in our hymn books" counts.
    let turned = is_any(lead, &["to"])
        && words
            .get(your + 4)
            .is_some_and(|word| is_any(word, &["turn", "go", "open", "flip"]));
    (name
        && is_any(within, &["in", "from"])
        && (is_any(lead, &["number", "no", "page", "hymn", "song"]) || turned))
        .then(|| (number, is_any(lead, &["page"])))
}

/// Words that make "hymn ... is 12" talk about something other than which hymn it is:
/// "the hymn we sang is 300 years old", "the hymn writer is 80".
const NOT_A_FRAME: &[&str] = &[
    "we",
    "i",
    "you",
    "he",
    "she",
    "they",
    "it",
    "that",
    "which",
    "who",
    "writer",
    "writers",
    "author",
    "composer",
    "practice",
    "rehearsal",
    "book",
    "books",
    "sheet",
    "sheets",
    "board",
    "list",
    "count",
    "number",
    "numbers",
    "sang",
    "sung",
];

/// "Our hymn of praise is 12" or "the hymn for the offertory will be 340": a short "of" or
/// "for" phrase, or a time of day, between the hymn word and "is" or "will be" its number.
fn number_after_frame(tail: &[Token], text: &str, called: bool) -> Option<i32> {
    if !tail
        .first()?
        .is_any(&["of", "for", "this", "today", "tonight"])
    {
        return None;
    }
    let at = tail
        .iter()
        .take(6)
        .position(|token| token.is_any(&["is", "will"]))?;
    let plain = tail[..at]
        .iter()
        .all(|token| matches!(token.kind, Kind::Word(_)) && !token.is_any(NOT_A_FRAME));
    plain
        .then(|| number_after_cue(&tail[at..], text, false, called))
        .flatten()
}

/// "Take your hymnals and turn to number 245" or "Hymnals please, number 330": the books are
/// opened, and the number is called after a few words that only open them. A bare "number 1" may
/// be the first point of a list, and "go to number 12 Church Street" an address.
fn number_after_books(tail: &[Token], text: &str) -> Option<i32> {
    const OPENING: &[&str] = &[
        "book", "books", "and", "then", "please", "kindly", "now", "let", "us", "let's", "let’s",
        "turn", "open", "go", "find", "it", "them", "with", "me", "to", "number", "no",
    ];
    let at = tail.iter().position(Token::is_number)?;
    let said = |words: &[&str]| tail[..at].iter().any(|token| token.is_any(words));
    let opening = tail[..at]
        .iter()
        .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop) || token.is_any(OPENING));
    let numbered = tail[..at].last()?.is_any(&["number", "no"]) && !said(&["go"]);
    let called = || number_after_cue(&tail[at..], text, false, true).filter(|_| numbered);
    opening
        .then(|| number_after_call(tail, text).or_else(called))?
        .filter(|&number| number >= 10 || said(&["to", "find"]))
}

/// Whether a hymn word after `before` is talk, as in "that old hymn". "Take a hymnal" asks for
/// one, so it still waits for the number.
fn hymn_is_talked_of(before: &str) -> bool {
    let mut words = last_words(before, 3);
    let last = words.next().unwrap_or("");
    is_any(last, NOT_A_CALL)
        && !(is_any(last, &["a", "an"])
            && words.any(|word| is_any(word, &["take", "grab", "get", "pick", "bring"])))
}

/// Whether the hymn books said after `before` are being opened, so a number is coming: "Take
/// your hymn books" or "Your hymnals, please". "Put away your hymn books" and "thank you for
/// holding your hymnals" call for none.
fn opens_the_books(before: &str) -> bool {
    const OPENS: &[&str] = &[
        "take", "open", "turn", "get", "grab", "pick", "bring", "find", "reach", "use", "sing",
        "singing", "let's", "let", "go",
    ];
    let said = last_sentence(before);
    let mut words = last_words(said, 6)
        .filter(|word| !word.is_empty() && !word.eq_ignore_ascii_case("your"))
        .peekable();
    words.peek().is_none() || words.any(|word| is_any(word, OPENS))
}

/// Whether what follows a hymn word is only a call that still wants its
/// number, up to the next stop.
fn calls_for_number(tail: &[Token]) -> bool {
    tail.iter()
        .take_while(|token| {
            !matches!(
                token.kind,
                Kind::Stop | Kind::Comma | Kind::Colon | Kind::Dash
            )
        })
        .all(|token| token.kind == Kind::Other || token.is_any(CALL_TAIL))
}

/// The hymn word waits for a number. After "our opening hymn is" a title
/// can still come, so the title stays allowed.
fn hymn_hold(before: &str, hold: Option<&PendingKind>) -> PendingKind {
    let allow_title = matches!(hold, Some(PendingKind::Title { .. }))
        || before
            .split_whitespace()
            .rev()
            .take(6)
            .any(|word| is_any(word, &["take", "open", "turn", "sing", "singing"]));
    PendingKind::Number { allow_title }
}

/// A number straight after a call to sing, as in "let us sing number 245" or "let us sing
/// song number 245".
/// A bare one must stand alone, so "let's sing 2 songs" and "let's sing
/// 10,000 Reasons" aren't hymns.
pub(super) fn number_after_singing(tail: &[Token], text: &str) -> Option<i32> {
    // "Our opening hymn is taken from number 107", "let us sing from number 107".
    let is = usize::from(tail.first()?.is_any(&["is"]));
    if past_source(tail, is) != is {
        return number_after_cue(&tail[is..], text, false, true);
    }
    match tail.first()?.kind {
        Kind::Word(_) if tail[0].is_any(&["number", "no"]) => {
            number_after_cue(tail, text, false, true)
        }
        Kind::Word(_) if tail[0].is_word("song") && tail.get(1)?.is_any(&["number", "no"]) => {
            number_after_cue(&tail[1..], text, false, true)
        }
        Kind::Number(_)
            if !text[tail[0].start..]
                .split_whitespace()
                .next()
                .is_some_and(is_grouped_number) =>
        {
            read_pending_number(tail, text)
        }
        _ => None,
    }
}
