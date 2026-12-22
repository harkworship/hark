//! Hears a song called by its code in the Twi supplement, the Nkekaho: "N31", "NG 3",
//! "Nkekaho number 31". The app finds the song whose title starts with that code.

use std::ops::Range;

use super::hymn_word::SUNG;
use super::take_backs::refuses;
use super::words::FILLER;
use crate::direct::parser::{
    among, clause, consume_number_at, lowered, negated, tokenize, Kind, Token, CORRECTION_WORDS,
};

/// A code heard in a fragment.
pub(super) struct Code {
    /// "N31" or "NG3".
    pub name: String,
    /// The number in the code, so a hymn number read from the same words can be dropped.
    pub number: i32,
    /// A call to sing, the Nkekaho or the Twi hymnal came with it, so it may be queued.
    pub sure: bool,
    /// Where the code was said in the fragment, so a title read from it can be dropped.
    pub said: Range<usize>,
}

#[derive(Clone, Copy, PartialEq)]
enum Form {
    /// "Nkekaho 31": the supplement named, so it is a code whatever else is said.
    Named,
    /// "N 31", "N31", "NG 3", "SDN 31": letters that are often something else.
    Letters,
}

/// Words that can follow a code that is a call: "N 4 with me", "NG 18 please".
/// "N 3 part harmony", "n 40 days" and "Seat N 12 is free" are not calls.
const CODE_TAIL: &[&str] = &[
    "please", "everyone", "everybody", "together", "and", "in", "from", "on", "the", "our", "your", "let's",
    "let’s", "let", "we", "church", "brethren", "all", "instead", "with", "this", "today", "now",
    "sorry", "for", "again",
];

/// Words that say a song is wanted, so a code with one of them may be queued.
const CODE_CUES: &[&str] = &[
    "hymn", "hymns", "hymnal", "hymnals", "song", "songs", "sing", "singing", "twi", "turn",
    "open", "take", "rise", "stand",
];

/// Words that make "N1" a road, so a cue like "turn" or "take" beside it is no call.
const ROAD: &[&str] = &[
    "road", "roads", "highway", "motorway", "junction", "roundabout", "traffic", "onto", "drove",
    "driving",
];

/// Words that make "N14" a place to sit, stand or go: "row N 14", "Gate number N3".
const PLACES: &[&str] = &[
    "row", "seat", "gate", "block", "room", "line", "bus", "route", "section", "table", "building", "flat",
    "house", "lane", "plot", "zone", "terminal", "platform", "exit", "aisle", "floor",
];

/// Words that can come before the number after the Nkekaho is named: "Nkekaho number 31".
const NUMBER_WORDS: &[&str] = &["number", "no"];

/// A code is never over 99, which also keeps "n 1844" and "n 2020" out.
const MAX_CODE: i32 = 99;

/// Whether a fragment could hold a code, read on its bytes so sermon text costs no more than
/// a scan: a word that is "n" alone, or starts "n" then a digit, "ng" or "nk", or "sdn".
pub(super) fn might_hold(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.iter().enumerate().any(|(at, &byte)| {
        let starts = at == 0 || !bytes[at - 1].is_ascii_alphanumeric() && bytes[at - 1] != b'\'';
        let next = bytes.get(at + 1).map(u8::to_ascii_lowercase);
        match byte.to_ascii_lowercase() {
            b'n' if starts => {
                next.is_none_or(|ch| ch.is_ascii_digit() || matches!(ch, b' ' | b'.' | b',' | b'g' | b'k'))
            }
            b's' if starts => text.get(at..at + 3).is_some_and(|word| word.eq_ignore_ascii_case("sdn")),
            _ => false,
        }
    })
}

/// A title without the code it is listed under: "Awake My Soul" for "N1 · Awake My Soul".
/// People say the title alone.
pub fn plain_title(title: &str) -> &str {
    title.split_once(" · ").filter(|(code, _)| glued(code).is_some()).map_or(title, |(_, plain)| plain)
}

/// "Nkekaho", as Whisper may write it with Twi letters.
fn is_nkekaho(word: &str) -> bool {
    let folded: String = word.chars().map(|ch| match ch {
        'ɛ' | 'Ɛ' => 'e',
        'ɔ' | 'Ɔ' => 'o',
        other => other.to_ascii_lowercase(),
    }).collect();
    folded == "nkekaho"
}

/// Whether a fragment names the Nkekaho with no number after it, as in "Let us sing from the
/// Nkekaho.", so a number opening the next fragment is a code.
pub(super) fn names_supplement(text: &str) -> bool {
    let tokens = tokenize(text);
    let Some(at) = tokens.iter().rposition(|token| matches!(token.kind, Kind::Word(word) if is_nkekaho(word))) else {
        return false;
    };
    let rest = &tokens[at + 1..];
    let before = &text[..tokens[at].start];
    rest.iter().all(|token| matches!(token.kind, Kind::Stop | Kind::Comma | Kind::Dash) || token.is_any(NUMBER_WORDS))
        && !negated(before)
        && !sung(before)
}

/// Whether a title read from a fragment is only the supplement named, as "from the Nkekaho".
pub(super) fn is_supplement(title: &str) -> bool {
    title.split_whitespace().any(|word| is_nkekaho(word.trim_matches(|ch: char| !ch.is_alphanumeric())))
}

/// The code a fragment calls for. `before` is the fragment before, read for a cue when the
/// code opens this one. `armed` says the fragment before named the Nkekaho with no number,
/// so a number opening this one is its code ("Let us sing from the Nkekaho." then "18.").
pub(super) fn heard_code(text: &str, before: &str, armed: bool) -> Option<Code> {
    let tokens = tokenize(text);
    if armed {
        if let Some(code) = answered(&tokens) {
            return Some(code);
        }
    }
    let mut best: Option<Code> = None;
    let mut at = 0;
    while at < tokens.len() {
        let Some((prefix, number, end, form)) = code_at(&tokens, at) else {
            at += 1;
            continue;
        };
        let start = tokens[at].start;
        let said = start..tokens[end - 1].end;
        at = end;
        let Some(code) = judge(text, &tokens, (start, end), before, form)
            .map(|sure| Code { name: format!("{prefix}{number}"), number, sure, said })
        else {
            continue;
        };
        // The first code stands unless a later one corrects it: "N 13, sorry, N 14".
        best = match best {
            Some(first) if !corrects(&text[first.said.end..code.said.start]) => Some(first),
            _ => Some(code),
        };
    }
    best
}

/// A number opening the fragment after the Nkekaho was named: "Number 18." or "Thirty five."
fn answered(tokens: &[Token<'_>]) -> Option<Code> {
    let words = |token: &&Token<'_>| !token.is_any(FILLER) && !matches!(token.kind, Kind::Comma);
    let first = tokens.iter().position(|token| words(&token))?;
    let from = if tokens[first].is_any(NUMBER_WORDS) { past_stop(tokens, first) } else { first };
    let (number, end) = consume_number_at(tokens, from).filter(|&(number, _)| (1..=MAX_CODE).contains(&number))?;
    ends_call(tokens, end).then(|| Code {
        name: format!("N{number}"),
        number,
        sure: true,
        said: tokens[first].start..tokens[end - 1].end,
    })
}

/// A code starting at `at`: its letters, its number, the token after it, and how it was said.
fn code_at(tokens: &[Token<'_>], at: usize) -> Option<(&'static str, i32, usize, Form)> {
    let Kind::Word(word) = tokens[at].kind else { return None };
    let (prefix, from, form) = if is_nkekaho(word) {
        // "The Nkekaho, number 18" pauses after the name.
        let next = at + 1 + usize::from(tokens.get(at + 1).is_some_and(|token| token.kind == Kind::Comma));
        let from = if tokens.get(next).is_some_and(|token| token.is_any(NUMBER_WORDS)) {
            past_stop(tokens, next)
        } else {
            next
        };
        ("N", from, Form::Named)
    } else if word.eq_ignore_ascii_case("n") || word.eq_ignore_ascii_case("sdn") {
        let from = past_stop(tokens, at);
        // "N G seven".
        if word.eq_ignore_ascii_case("n") && tokens.get(from).is_some_and(|token| token.is_word("g")) {
            ("NG", from + 1, Form::Letters)
        } else {
            ("N", from, Form::Letters)
        }
    } else if word.eq_ignore_ascii_case("ng") {
        ("NG", at + 1, Form::Letters)
    } else {
        return glued(word).map(|(prefix, number)| (prefix, number, at + 1, Form::Letters));
    };
    let (number, end) = consume_number_at(tokens, from)?;
    (1..=MAX_CODE).contains(&number).then_some((prefix, number, end, form))
}

/// The token after the word at `at`, past a stop written straight after it, as in "N. 4" or "no. 17".
fn past_stop(tokens: &[Token<'_>], at: usize) -> usize {
    let stop = tokens.get(at + 1).is_some_and(|token| token.kind == Kind::Stop && token.start == tokens[at].end);
    at + 1 + usize::from(stop)
}

/// "N31" or "NG3" written as one word.
fn glued(word: &str) -> Option<(&'static str, i32)> {
    let low = word.to_ascii_lowercase();
    let (prefix, digits) = if let Some(rest) = low.strip_prefix("ng") {
        ("NG", rest)
    } else {
        ("N", low.strip_prefix('n')?)
    };
    let whole = (1..=2).contains(&digits.len())
        && !digits.starts_with('0')
        && digits.bytes().all(|byte| byte.is_ascii_digit());
    whole.then(|| digits.parse().ok()).flatten().map(|number| (prefix, number))
}

/// Whether a code is a call, and if so whether it is sure. `span` is its first token and the
/// token after it.
fn judge(text: &str, tokens: &[Token<'_>], (start, end): (usize, usize), before: &str, form: Form) -> Option<bool> {
    let first = tokens.iter().position(|token| token.start == start)?;
    // "30 n 31" and "John 3 n 16" use "n" for "and".
    let prior = tokens[..first].iter().rev().find(|token| token.kind != Kind::Comma);
    if form == Form::Letters && prior.is_some_and(Token::is_number) {
        return None;
    }
    // "Row N 14" and "gate number N3" are places.
    let named = tokens[..first].iter().rev().find(|token| !token.is_any(NUMBER_WORDS));
    if form == Form::Letters && named.is_some_and(|token| token.is_any(PLACES)) {
        return None;
    }
    if !ends_call(tokens, end) {
        return None;
    }
    let lead = &text[..start];
    if negated(lead) || sung(lead) {
        return None;
    }
    let low = lowered(lead);
    let lead_clause = clause(&low);
    let rest = text.get(tokens.get(end).map_or(text.len(), |token| token.start)..).unwrap_or("");
    let rest = rest.split(['.', '!', '?']).next().unwrap_or("");
    // A code that opens its fragment is read with the fragment before: "Turn in your hymnals to." then "N 41."
    let opens = lead_clause.split_whitespace().all(|word| among(word.trim_matches(|ch: char| !ch.is_alphanumeric()), FILLER));
    let cued = |words: &str| {
        words.split(|ch: char| !ch.is_alphanumeric()).any(|word| among(word, CODE_CUES) || is_nkekaho(word))
    };
    // "We go to N1 and turn left at Kasoa" is the road, whatever cue is in it.
    let road = [lead_clause, rest].iter().any(|words| tells_the_way(words));
    let sure = form == Form::Named
        || !road && (cued(lead_clause) || cued(rest) || (opens && cued(before)));
    if sure {
        // "We'll sing N31 on Sunday" is another day's song: a card.
        let after = tokens.get(end - 1).map_or("", |token| &text[token.end..]);
        return Some(!refuses(lead, after));
    }
    // With no cue, only a code said almost alone is a card: "N 31." or "Number N31." So is one
    // said straight after "go to", as in "Let us go to N 15.", since "go" is no song word.
    let pause = tokens.get(end).is_none_or(|token| matches!(token.kind, Kind::Stop | Kind::Comma));
    let alone = lead_clause.split_whitespace().count() <= 3 || goes_to(lead_clause);
    (alone && pause).then_some(false)
}

/// Whether words tell the way on a road: "turn left at", "take the highway".
fn tells_the_way(words: &str) -> bool {
    let words: Vec<&str> = words.split(|ch: char| !ch.is_alphanumeric()).filter(|word| !word.is_empty()).collect();
    words.iter().any(|word| among(word, ROAD))
        || words.windows(2).any(|pair| among(pair[0], &["turn", "turned"]) && among(pair[1], &["left", "right"]))
}

/// Whether words end in "go to": "Let us go to" before a code.
fn goes_to(words: &str) -> bool {
    let mut words = words.split_whitespace().rev().map(|word| word.trim_matches(|ch: char| !ch.is_alphanumeric()));
    words.next().is_some_and(|word| word.eq_ignore_ascii_case("to"))
        && words.next().is_some_and(|word| word.eq_ignore_ascii_case("go"))
}

/// Whether the words after a code let it be a call: the end, a pause, or a word like "please".
fn ends_call(tokens: &[Token<'_>], end: usize) -> bool {
    tokens.get(end).is_none_or(|token| match token.kind {
        Kind::Stop | Kind::Comma | Kind::Dash => true,
        Kind::Word(_) => token.is_any(CODE_TAIL) || token.is_any(FILLER),
        _ => false,
    })
}

/// "We sang N 31 last week" is another service.
fn sung(lead: &str) -> bool {
    let low = lowered(lead);
    clause(&low).split(|ch: char| !ch.is_alphanumeric()).any(|word| among(word, SUNG))
}

/// Whether the words between two codes correct the first: "sorry", "no", "I mean".
fn corrects(between: &str) -> bool {
    let low = lowered(between);
    low.split(|ch: char| !ch.is_alphanumeric() && ch != '\'')
        .any(|word| among(word, CORRECTION_WORDS) || word == "no" || word == "mean")
}

#[cfg(test)]
mod tests {
    use super::super::{SongQuery, SongSpotter};

    /// What a run of fragments gives, as "N31 sure", "N31 card", "hymn 31" or "title ...".
    fn heard(fragments: &[&str]) -> Vec<String> {
        let mut spotter = SongSpotter::new();
        fragments
            .iter()
            .flat_map(|text| spotter.spot(text))
            .map(|query| match query {
                SongQuery::HymnCode { code, sure, .. } => format!("{code} {}", if sure { "sure" } else { "card" }),
                SongQuery::HymnNumber { number, .. } => format!("hymn {number}"),
                SongQuery::HymnCard { number, .. } => format!("hymn card {number}"),
                SongQuery::Title(title) => format!("title {}", title.text),
            })
            .collect()
    }

    #[test]
    fn hears_a_code_said_with_a_call() {
        for (text, want) in [
            ("Now we sing N 23.", "N23 sure"),
            ("Kindly turn to N9 in your hymnals.", "N9 sure"),
            ("Everyone sing NG 4.", "NG4 sure"),
            ("Sing NG3 everybody.", "NG3 sure"),
            ("We sing n g eleven together.", "NG11 sure"),
            ("Open Nkekaho no. 17.", "N17 sure"),
            ("Nkɛkaho fifty, please.", "N50 sure"),
            ("Our hymn this evening is N. 6.", "N6 sure"),
            ("Our hymn is N forty two.", "N42 sure"),
        ] {
            assert_eq!(heard(&[text]), [want], "{text}");
        }
    }

    #[test]
    fn a_code_for_another_day_is_a_card() {
        for text in [
            "We'll sing N31 on Sunday.",
            "We'll sing N31 and N32 next Sunday.",
            "Let us turn to Nkekaho 31 on Wednesday.",
        ] {
            assert_eq!(heard(&[text]), ["N31 card"], "{text}");
        }
        for text in ["Let us sing N31 today.", "Let us sing N31 this morning."] {
            assert_eq!(heard(&[text]), ["N31 sure"], "{text}");
        }
    }

    #[test]
    fn a_code_said_almost_alone_is_a_card() {
        assert_eq!(heard(&["N 31."]), ["N31 card"]);
        assert_eq!(heard(&["SDN 31."]), ["N31 card"]);
        assert_eq!(heard(&["Number N31."]), ["N31 card"]);
    }

    #[test]
    fn a_code_said_after_go_to_is_a_card() {
        for text in ["Let us go to N 15.", "let us go to n 15.", "Let Us Go To N15.", "Now we go to N 15, please."] {
            assert_eq!(heard(&[text]), ["N15 card"], "{text}");
        }
        assert_eq!(heard(&["Let us go to.", "N 15."]), ["N15 card"]);
        // A place on the road is no call.
        for text in ["Let us go to N 15 junction.", "We go to N1 and then Kasoa.", "Go to N 1 after church."] {
            assert!(heard(&[text]).iter().all(|got| !got.starts_with('N')), "{text}: {:?}", heard(&[text]));
        }
    }

    #[test]
    fn a_road_is_never_a_sure_code() {
        for text in [
            "We go to N1 and turn left at Kasoa.",
            "Turn left at N1.",
            "Turn onto N1.",
            "Take N1 and the N6 road.",
            "We take the highway, N1, to Winneba.",
        ] {
            assert!(heard(&[text]).iter().all(|got| !got.ends_with("sure")), "{text}: {:?}", heard(&[text]));
        }
        assert_eq!(heard(&["All right, turn to N1."]), ["N1 sure"]);
        assert_eq!(heard(&["Those left, stand and sing N1."]), ["N1 sure"]);
    }

    #[test]
    fn a_title_is_said_without_its_code() {
        for (listed, plain) in [
            ("N1 \u{b7} Awake My Soul", "Awake My Soul"),
            ("NG3 \u{b7} Yesu Ne Me", "Yesu Ne Me"),
            ("Nearer \u{b7} Still Nearer", "Nearer \u{b7} Still Nearer"),
            ("Amazing Grace", "Amazing Grace"),
        ] {
            assert_eq!(super::plain_title(listed), plain);
        }
    }

    #[test]
    fn a_code_takes_a_number_named_in_the_fragment_before() {
        assert_eq!(heard(&["Let's all sing from Nkekaho.", "Number twenty."]), ["N20 sure"]);
        assert_eq!(heard(&["Let us sing from the Nkekaho, number 18."]), ["N18 sure"]);
        assert_eq!(heard(&["Turn your hymn books to.", "NG 2."]), ["NG2 sure"]);
        // Only the very next fragment answers it.
        assert!(heard(&["Let's all sing from Nkekaho.", "Amen.", "Twenty."]).iter().all(|got| !got.starts_with('N')));
    }

    #[test]
    fn the_last_code_wins_only_after_a_correction() {
        assert_eq!(heard(&["Sing N 8, no, N 9."]), ["N9 sure"]);
        assert_eq!(heard(&["n 31, like n one."]), ["N31 card"]);
    }

    #[test]
    fn n_for_and_or_in_and_other_letters_are_no_code() {
        for text in [
            "Between 12 n 13 cars were parked.",
            "Luke 4 n 18, the spirit of the Lord.",
            "n 33 AD he was crucified.",
            "n 7 days God made it all.",
            "She came n 2 hours late.",
            "Sing it n 2 voices.",
            "Route N 8 is closed.",
            "Book N12 tickets online.",
            "The N50 bus to Kumasi.",
            "I am standing in row N 14, and we sing every week.",
            "Seat N 12, please stand and sing.",
            "Gate number N3, please open it.",
            "We sang N 5 at the wedding.",
            "Let's not sing N 5.",
            "Sing the Nkekaho more.",
            "n 1990 my father died.",
        ] {
            assert!(heard(&[text]).iter().all(|got| !got.starts_with('N')), "{text}: {:?}", heard(&[text]));
        }
    }

    #[test]
    fn the_code_replaces_the_number_or_title_read_from_it() {
        assert_eq!(heard(&["Hymn N 26 in the Twi hymnal."]), ["N26 sure"]);
        assert_eq!(heard(&["Our closing song is N twelve from the Nkekaho."]), ["N12 sure"]);
        assert_eq!(heard(&["Let us sing from the Nkekaho."]), Vec::<String>::new());
    }
}
