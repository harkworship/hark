//! Reads a hymn number out of the words after a hymn word.

use super::counts::{counted, counted_noun, counts_after_fix, tells_time, QUANTITY_WORDS};
use super::cues::turns_to;
use super::digits::{
    digit_at, digit_run, digit_value, number_goes_on, number_joint, spoken_hundreds,
};
use super::hymn_word::past_call_words;
use super::number_fixes::{refusal_lead, refused_fix, HEDGES, MAX_FIXES};
use super::take_backs::hedge_follows;
use super::words::{last_words, names_a_book, sentence_tail};
use crate::direct::parser::{
    among as is_any, announces_later, cancels, consume_number_at, explained_gap, grouped_hundreds,
    marker_run, negated, opens_with_number, parse_spoken_number, tokenize, Kind, Token,
};
use crate::direct::sentences::last_sentence;

/// What can follow a hymn number that stands on its own, as in "34, please"
/// or "45 in the red hymnal". "Three of us went" is not a hymn.
const AFTER_NUMBER: &[&str] = &[
    "please", "everyone", "together", "and", "in", "from", "on", "the", "our", "your", "let's",
    "let’s", "let", "we", "church", "brethren", "all", "instead",
];

/// Words that can follow a hymn number and end in "s" without being a count.
pub(super) const NUMBER_TAIL: &[&str] = &[
    "verse",
    "verses",
    "stanza",
    "stanzas",
    "hymns",
    "times",
    "as",
    "when",
    "while",
    "everybody",
    "everyone",
    "all",
    "now",
    "then",
    "to",
    "for",
    "of",
    "at",
    "with",
    "will",
    "stand",
    "standing",
    "sing",
    "again",
    "book",
    "books",
    "hymnal",
    "hymnals",
    "number",
    "um",
    "uh",
];

/// "Hymn 300" then "and 20": the tens a round hundred takes from the next fragment, whether
/// "and" joined them, and the words after them. A bare "20" may count something, so it is no
/// plain call.
pub(super) fn tens_after(number: i32, text: &str) -> Option<(i32, bool, &str)> {
    if number % 100 != 0 || number < 100 {
        return None;
    }
    let rest = text.trim_start();
    let and = rest
        .get(..4)
        .is_some_and(|head| head.eq_ignore_ascii_case("and "));
    let rest = if and { &rest[4..] } else { rest };
    let tokens = tokenize(rest);
    let (tens, end) = if and {
        hymn_number_at(&tokens, rest).filter(|&(_, end)| !counts_after_fix(&tokens, end))?
    } else {
        let tens = read_pending_number(&tokens, rest)?;
        (tens, hymn_number_at(&tokens, rest)?.1)
    };
    let after = &rest[tokens[end.checked_sub(1)?].end..];
    (1..100).contains(&tens).then_some((tens, and, after))
}

/// A hymn number said last in a fragment with no full stop, that the next
/// fragment could make bigger: "hymn four" then "hundred and six", "two
/// hundred and" then "six", or "thirty" then "four". Gives it back in words
/// so the two can be joined. A stop ("Hymn 4."), anything after it, or saying
/// it twice ("hymn nine, hymn nine") says the number was whole.
pub(super) fn open_number(number: i32, text: &str) -> Option<String> {
    const ONES: [&str; 9] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    ];
    let mut words = text.split_whitespace().rev();
    let mut last = words.next()?;
    // "Hymn four hundred and." is no 400: the stop is the pause before the rest.
    if last
        .trim_end_matches(['.', ','])
        .eq_ignore_ascii_case("and")
        && number % 100 == 0
    {
        last = words.next()?;
    }
    let said_twice = text
        .split(|ch: char| !ch.is_alphanumeric())
        .filter(|word| word.eq_ignore_ascii_case(last))
        .nth(1)
        .is_some();
    // "Hymn 5 stanza 2" ends on a digit that isn't the hymn number.
    let digits = last.chars().all(|ch| ch.is_ascii_digit()) && last.parse() == Ok(number);
    let said_last = digits
        || last.eq_ignore_ascii_case("hundred")
        || parse_spoken_number(last).is_some_and(|value| value == number || value == number % 100);
    if said_twice || !said_last {
        return None;
    }
    let index = |value: i32| usize::try_from(value - 1).ok().and_then(|at| ONES.get(at));
    match number {
        1..=9 => index(number).map(|word| (*word).to_owned()),
        // A "#" says the digits were written: "hymn 300" and "and twenty" is a card.
        100..=900 if number % 100 == 0 => index(number / 100)
            .map(|word| format!("{}{word} hundred", if digits { "#" } else { "" })),
        // "two fifty" with no stop was cut mid-speech, and "five" may follow.
        // Digits are whole: the transcriber already heard the number out.
        20..=990 if number % 10 == 0 && number % 100 != 10 && !digits => Some(String::new()),
        _ => None,
    }
}

/// A number in the fragment after a hymn cue. Unlike one in the same
/// sentence, it has to stand alone: "2 Corinthians" after "turn to the
/// hymnal" is a book.
pub(super) fn read_pending_number(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let (number, end) = hymn_number_at(tokens, text)?;
    let alone = match tokens.get(end) {
        None => true,
        Some(token) => match token.kind {
            Kind::Stop => true,
            // "20, 30 years" and "5, maybe 6" are counts, not a hymn.
            Kind::Comma => !number_follows(&tokens[end + 1..]),
            // "72 Great is thy faithfulness" names the hymn it numbers. A few words with no
            // number or book in them are a title, where "72 people" or "2 things" count. The
            // number has to open the fragment: "then 2 ushers will collect" is not a hymn.
            Kind::Word(_) => {
                token.is_any(AFTER_NUMBER) && !text[token.start..].starts_with(char::is_uppercase)
                    || tokens.len() >= end + 3
                        && text
                            .trim_start()
                            .starts_with(|ch: char| ch.is_ascii_digit())
                        && tokens[end..]
                            .iter()
                            .all(|t| matches!(t.kind, Kind::Word(_) | Kind::Stop))
                        && !counted(tokens, end)
                        && !token.is_any(QUANTITY_WORDS)
                        && !token.is_any(&["last", "o'clock", "oclock"])
                        && !names_a_book(text)
            }
            _ => false,
        },
    };
    alone.then_some(number)
}

/// The one number in `tokens` when it is called in a sentence of its own, as in "we are
/// singing 357", "let's go to 100" or "our first song is 300". Only a hymn word in the fragment
/// before makes this a hymn, and the number has to end its clause, so "we are singing in 5
/// minutes" and "share 2 things" stay talk.
pub(super) fn number_after_call(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let at = tokens.iter().position(Token::is_number)?;
    let (number, end) = hymn_value(tokens, at)?;
    if tokens[end..].iter().any(Token::is_number) || !(1..=1500).contains(&number) {
        return None;
    }
    let before = &text[..tokens[at].start];
    let said = sentence_tail(before);
    if negated(said) || announces_later(text) {
        return None;
    }
    let mut words = last_words(said, 6);
    let last = words.next()?;
    // "Point number 1" and "Sabbath school lesson number 4" number something else.
    let labelled = last_words(last_sentence(before), 2)
        .nth(1)
        .is_some_and(|word| !is_any(word, NUMBER_LEADS));
    let called = is_any(last, &["sing", "singing"])
        || is_any(last, &["number", "no"]) && !labelled
        || turns_to(said)
        || is_any(last, &["is", "be"])
            && words.any(|word| is_any(word, &["song", "hymn", "one", "selection"]));
    if !called {
        return None;
    }
    // Ends its clause, or only says when or who: "357, please" or "108 this morning".
    let rest = &tokens[end..];
    let ends = match rest.first().map(|token| token.kind) {
        None | Some(Kind::Stop | Kind::Comma) => true,
        _ => {
            let words: Vec<_> = rest
                .iter()
                .take_while(|token| token.kind != Kind::Stop && token.kind != Kind::Comma)
                .collect();
            words.len() <= 3
                && words.iter().all(|token| {
                    token.is_any(&[
                        "this",
                        "morning",
                        "evening",
                        "afternoon",
                        "today",
                        "tonight",
                        "now",
                        "please",
                        "together",
                        "everyone",
                        "everybody",
                        "church",
                        "brethren",
                    ])
                })
        }
    };
    ends.then_some(number)
}

/// Words that can come straight before "number" when it calls a hymn: "we are singing number
/// 45", "okay, number 45". Any other word says what is numbered: "point number 1".
const NUMBER_LEADS: &[&str] = &[
    "to", "at", "sing", "singing", "is", "be", "hymn", "song", "please", "now", "so", "okay", "ok",
    "and", "then", "with", "go", "turn", "find", "from", "what's", "what’s", "it's", "it’s",
];

/// "hymn 300 and twenty" is 320 said in two steps, so 300 alone is no hymn. `number` is the
/// round hundred at `at`. Gives the sum when "and" and a number under a hundred follow it, or
/// the hundred and true when they count something: "hymn 100 and 1 people came" is a card.
pub(super) fn with_and_tens(tokens: &[Token<'_>], at: usize, number: i32) -> (i32, bool) {
    // "Hymn 300, and 20" says it with a comma, as Whisper does.
    let comma = tokens.get(at + 1).is_some_and(|t| t.kind == Kind::Comma)
        && tokens.get(at + 2).is_some_and(|t| t.is_any(&["and"]));
    let at = at + usize::from(comma);
    let tens = match (number % 100 == 0, tokens.get(at + 1), tokens.get(at + 2)) {
        (true, Some(and), Some(next)) if and.is_any(&["and"]) => match next.kind {
            Kind::Number(tens) => Some(tens),
            Kind::Word(word) => parse_spoken_number(word),
            _ => None,
        },
        _ => None,
    };
    match tens.filter(|tens| (1..100).contains(tens)) {
        Some(_) if counted_noun(tokens, at + 3) => (number, true),
        Some(tens) => (number + tens, false),
        None => (
            number,
            tokens.get(at + 2).is_some_and(Token::is_number) && number % 100 == 0,
        ),
    }
}

/// Whether a number comes next, or after a hedge like "maybe" or "or".
pub(super) fn number_follows(tokens: &[Token<'_>]) -> bool {
    let skip = usize::from(tokens.first().is_some_and(|token| token.is_any(HEDGES)));
    consume_number_at(tokens, skip).is_some()
}

/// The hymn number at the start of `tokens` and the index after it.
pub(super) fn hymn_number_at(tokens: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let (number, end) = hymn_number_from(tokens, text, 0)?;
    // "hymn 100, maybe" and "hymn 2, wait, no" call it off.
    (!hedge_follows(tokens, end)).then_some((number, end))
}

pub(super) fn hymn_number_from(
    tokens: &[Token<'_>],
    text: &str,
    fixes: usize,
) -> Option<(i32, usize)> {
    match read_hymn_number(tokens, text, fixes) {
        Reading::Number(number, end) => Some((number, end)),
        Reading::Nothing | Reading::Doubt => None,
    }
}

/// What a read of a hymn number found. A doubt is a number said, then another
/// that nothing explains, so neither can be trusted.
enum Reading {
    Nothing,
    Doubt,
    Number(i32, usize),
}

fn read_hymn_number(tokens: &[Token<'_>], text: &str, fixes: usize) -> Reading {
    let mut start = 0;
    // "hymn books at number 77", "hymnals to number 34"
    // "Methodist Hymn Book, number 78" and "Hymn #245"
    let lead_word = |token: &Token<'_>| {
        token.is_any(&["books", "book", "to", "at"])
            || matches!(token.kind, Kind::Comma | Kind::Other)
    };
    while start < 3 && tokens.get(start).is_some_and(lead_word) {
        start += 1;
    }
    start = past_fillers(tokens, start);
    let lead = start;
    while start < lead + 3
        && tokens.get(start).is_some_and(|token| {
            token.is_any(&["number", "no", "is", "will", "be"])
                // "Open your hymnals to song number 145".
                || token.is_word("song")
                    && tokens.get(start + 1).is_some_and(|next| next.is_any(&["number", "no"]))
                || start > lead && matches!(token.kind, Kind::Colon | Kind::Other)
        })
    {
        let period_after_no = tokens[start].is_word("no")
            && tokens
                .get(start + 1)
                .is_some_and(|token| token.kind == Kind::Stop);
        start += 1 + usize::from(period_after_no);
    }
    let start = past_fillers(tokens, past_source(tokens, start));
    let Some((value, end)) = hymn_value(tokens, start) else {
        return Reading::Nothing;
    };
    let end = past_repeat(tokens, end, value);
    // "Hymn number 3, 4." or "2, 1, 2, 3" is read a digit at a time, but not as any hymn.
    if value < 10 && digit_at(tokens, end + number_joint(tokens, end)).is_some() {
        return Reading::Nothing;
    }
    // "hymn 45, not 45 but 46" refuses the call, so 45 stands for nothing.
    let mark = marker_run(tokens, end);
    let at = end + mark + refusal_lead(&tokens[end + mark..]);
    if let Some((_, right)) = refused_fix(&tokens[at..], text).filter(|&(said, _)| said == value) {
        return right.map_or(Reading::Nothing, |(number, last)| {
            Reading::Number(number, at + last)
        });
    }
    // "hymn ten, no, eleven" and "hymn 245. Sorry, 254." say the last number.
    let run = mark;
    if run > 0 {
        let mut next = end + run;
        while tokens.get(next).is_some_and(|token| {
            token.kind == Kind::Comma
                || token.is_any(&["it's", "it’s", "it", "is", "hymn", "number"])
        }) {
            next += 1;
        }
        let again = if fixes < MAX_FIXES {
            read_hymn_number(&tokens[next..], text, fixes + 1)
        } else {
            Reading::Nothing
        };
        match again {
            // "sorry, 3 of us came late" and "sorry, 2 more announcements" count
            // something, so the first number stands.
            Reading::Number(number, last) if !counts_after_fix(&tokens[next..], last) => {
                return Reading::Number(number, next + last);
            }
            // A fix that can't be trusted takes the first number's call with it.
            Reading::Doubt => return Reading::Doubt,
            // "scratch that" with no number after it cancels the call.
            Reading::Nothing if cancels(tokens, end, run) => return Reading::Nothing,
            _ => {}
        }
    } else if later_numbers(tokens, text, end, value).1 || number_goes_on(tokens, end) {
        return Reading::Doubt;
    }
    // "hymn 145 verse 3" picks a verse, where "hymn 3 verses long" counts them.
    let picks_a_verse = tokens
        .get(end)
        .is_some_and(|token| token.is_any(&["verse", "verses", "stanza", "stanzas"]))
        && hymn_value(tokens, end + 1).is_some();
    if !picks_a_verse
        && tokens.get(end).is_some_and(|token| {
            token.is_number() || token.kind == Kind::Colon || token.is_any(QUANTITY_WORDS)
        })
        && !says_how_often(tokens, end)
    {
        return Reading::Nothing;
    }
    if (1..=999).contains(&value) && !tells_time(tokens, end) {
        Reading::Number(value, end)
    } else {
        Reading::Nothing
    }
}

/// Whether the number at `at` says how often to sing: "hymn 72 one more time", "two times".
fn says_how_often(tokens: &[Token<'_>], at: usize) -> bool {
    let is = |at: usize, words: &[&str]| tokens.get(at).is_some_and(|token| token.is_any(words));
    let time = at + if is(at + 1, &["more", "last"]) { 2 } else { 1 };
    tokens.get(at).is_some_and(Token::is_number) && is(time, &["time", "times"])
}

/// Where the number of a hymn starts when it is said to come from there: "our opening hymn
/// from number 107", "is taken from 107." Anything else leaves `at` as it is, and "a hymn from
/// 200 years ago" names no number.
pub(super) fn past_source(tokens: &[Token<'_>], at: usize) -> usize {
    let word = |at: usize, list: &[&str]| tokens.get(at).is_some_and(|token| token.is_any(list));
    let from = at + usize::from(word(at, &["taken", "comes", "coming", "come"]));
    if !word(from, &["from"]) {
        return at;
    }
    if word(from + 1, &["number"]) {
        return from + 2;
    }
    let alone = |(_, end): (i32, usize)| tokens.get(end).is_none_or(|token| token.kind == Kind::Stop);
    if hymn_value(tokens, from + 1).is_some_and(alone) { from + 1 } else { at }
}

/// Where a hymn number said again ends. After a comma it is read digit by digit or whole: "hymn
/// 145, one four five", "hymn 60, six zero". With no comma it must be the same number and the
/// last thing said: "hymn 108 108". Any other number leaves `end` as it is.
fn past_repeat(tokens: &[Token<'_>], end: usize, value: i32) -> usize {
    if value < 10 {
        return end;
    }
    if tokens.get(end).is_none_or(|token| token.kind != Kind::Comma) {
        let mut last = end;
        // "108.108" has a dot between the two, which reads as chapter and verse.
        let dot = |at: usize| usize::from(tokens.get(at).is_some_and(|t| t.kind == Kind::Colon));
        while let Some((_, after)) =
            hymn_value(tokens, last + dot(last)).filter(|&(again, _)| again == value)
        {
            last = after;
        }
        let ends = tokens
            .get(last)
            .is_none_or(|token| matches!(token.kind, Kind::Comma | Kind::Stop));
        return if ends { last } else { end };
    }
    if let Some((_, after)) = hymn_value(tokens, end + 1).filter(|&(again, _)| again == value) {
        return after;
    }
    let (mut said, mut last) = (0, end);
    let mut at = end + 1;
    while let Some(digit) = digit_at(tokens, at).filter(|_| said <= value) {
        said = said * 10 + digit;
        last = at + 1;
        at = last + number_joint(tokens, last);
    }
    if said == value {
        last
    } else {
        end
    }
}

/// Words that say what the number after them is, so it is no second hymn.
const NUMBER_LABELS: &[&str] = &[
    "verse", "verses", "stanza", "stanzas", "page", "pages", "not", "instead", "rather",
];

/// The numbers said after the hymn number that ends at `end`: the hymns a
/// connector adds ("hymn 60 and 63", "hymn 60, then we sing 63"), and whether
/// a second number came that nothing explains ("hymn 60, uh, 63"), which
/// leaves the first doubtful. Two numbers in a row, as in "3 30", are a time.
pub(super) fn later_numbers(
    tokens: &[Token<'_>],
    text: &str,
    end: usize,
    value: i32,
) -> (Vec<i32>, bool) {
    let mut found = Vec::new();
    let (mut from, mut last) = (end, value);
    while let Some(at) =
        (from..tokens.len().min(from + 8)).find(|&at| matches!(tokens[at].kind, Kind::Number(_)))
    {
        let gap = &tokens[from..at];
        let Some((next, after)) = hymn_value(tokens, at) else {
            break;
        };
        let new = next != last
            && (1..=999).contains(&next)
            && !counts_after_fix(&tokens[at..], after - at)
            && !says_how_often(tokens, at)
            && !names_a_book(&text[tokens[at].start..]);
        let said = gap
            .iter()
            .filter(|token| matches!(token.kind, Kind::Word(_)))
            .count();
        let explained = explained_gap(past_call_words(gap), false);
        if new && said > 0 && explained && !hedge_follows(tokens, after) {
            found.push(next);
            (from, last) = (after, next);
            continue;
        }
        let plain = gap.iter().all(|token| match token.kind {
            Kind::Comma => true,
            Kind::Word(_) => !token.is_any(NUMBER_LABELS) && !names_a_book(&text[token.start..]),
            _ => false,
        });
        let doubt = found.is_empty() && new && !explained && said <= 3 && plain;
        return (found, doubt && !gap.is_empty());
    }
    (found, false)
}

/// Past a filler and its commas at `at`, as in "hymn, uh, 45" or "hymn number, um, 256".
fn past_fillers(tokens: &[Token<'_>], at: usize) -> usize {
    const FILLERS: &[&str] = &["uh", "um", "er", "erm", "ah", "eh", "hmm"];
    let skip = |token: &Token<'_>| token.kind == Kind::Comma || token.is_any(FILLERS);
    let end = at
        + tokens[at.min(tokens.len())..]
            .iter()
            .take_while(|t| skip(t))
            .count();
    if tokens[at.min(end)..end]
        .iter()
        .any(|token| token.is_any(FILLERS))
    {
        end
    } else {
        at
    }
}

/// The number at `start` however it is said: a digit at a time, a pair as in "two fifty"
/// (250), with "hundred" in it, or plain.
pub(super) fn hymn_value(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    digit_run(tokens, start)
        .or_else(|| grouped_hundreds(tokens, start))
        .or_else(|| grouped_with_dash(tokens, start))
        .or_else(|| spoken_hundreds(tokens, start))
        .or_else(|| consume_number_at(tokens, start))
}

/// "two-fifty" or "three-sixty-five": a pair said as one word.
fn grouped_with_dash(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    let hundreds = tokens
        .get(start)
        .and_then(|token| digit_value(token, None))
        .filter(|&n| n > 0)?;
    if !matches!(tokens[start].kind, Kind::Word(_))
        || tokens.get(start + 1)?.kind != Kind::Dash
        || number_joint(tokens, start + 1) == 0
    {
        return None;
    }
    let (tens, end) =
        consume_number_at(tokens, start + 2).filter(|&(n, _)| (10..100).contains(&n))?;
    Some((hundreds * 100 + tens, end))
}

/// The number after a connector that opens the fragment ("and then 121").
pub(super) fn connected_number(tokens: &[Token<'_>], text: &str) -> Option<i32> {
    let at = tokens.iter().position(Token::is_number)?;
    explained_gap(&tokens[..at], false).then(|| read_pending_number(&tokens[at..], text))?
}

/// Whether a fragment opens with a number no label owns ("verse 3" is no hymn).
pub(super) fn opens_with_bare_number(tokens: &[Token<'_>]) -> bool {
    opens_with_number(tokens) && !tokens.iter().any(|t| t.is_any(NUMBER_LABELS))
}

/// "10,000": digits grouped by commas name a title, where "3" or "45" is a
/// count or a hymn number.
pub(super) fn is_grouped_number(word: &str) -> bool {
    let mut groups = word.split(',');
    groups.next().is_some_and(|head| {
        (1..=3).contains(&head.len()) && head.bytes().all(|byte| byte.is_ascii_digit())
    }) && word.contains(',')
        && groups.all(|group| group.len() == 3 && group.bytes().all(|byte| byte.is_ascii_digit()))
}
