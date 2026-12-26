//! What follows a title: a second thought, an aside, a correction, or the rest of the title.

use super::read_title::TITLE_TRAILING_FILLER;
use super::take_backs::{
    hedge_len, is_pause, phrase_len, take_back_len, HEDGE_FIRST, HEDGE_TAIL, SWITCHES,
};
use super::titles::{
    capital_or_short, ends_on_joining_word, NOT_TITLE_START, PENDING_TITLE_MAX_WORDS,
    SENTENCE_STARTS, TITLE_MAX_WORDS,
};
use super::words::{addresses, word_char, FILLER};
use crate::direct::parser::{
    among as is_any, correction_phrase_len, explained_gap, marker_run, marker_run_with, tokenize,
    Bare, Kind, Token, CORRECTION_WORDS, HEDGES as TITLE_HEDGES,
};

pub(super) const PENDING_FILLER: &[&str] =
    &["all", "let", "us", "let's", "let’s", "everyone", "is"];

/// Words after "as" that start talk about the song, as in "Rock of Ages as
/// the offertory". "Just As I Am" goes on.
pub(super) const AS_THE: &[&str] = &["the", "our", "a", "we"];

/// Words after a comma that start the next call, as in "Oceans, let us sing".
pub(super) const AFTER_TITLE_COMMA: &[&str] = &[
    "let",
    "let's",
    "let’s",
    "everyone",
    "everybody",
    "church",
    "please",
    "all",
    "and",
];

/// Words that start the next sentence rather than the rest of a title.
pub(super) const NOT_GOING_ON: &[&str] = &[
    "let",
    "let's",
    "let’s",
    "we",
    "we'll",
    "we’ll",
    "i",
    "you",
    "everyone",
    "everybody",
    "church",
    "now",
    "amen",
    "stand",
    "sit",
    "turn",
    "hallelujah",
    "halleluyah",
    "alleluia",
    "hosanna",
    "praise",
    "glory",
    "thank",
    "thanks",
    "come",
    "clap",
    "sing",
    "yes",
];

/// Whether the words of `title`, as said in `after`, have a comma before a short
/// tail or a word of address between them.
pub(super) fn crosses_aside(after: &str, title: &str) -> bool {
    let strip = |raw: &str| raw.trim_matches(|ch: char| !word_char(ch)).to_owned();
    let count = title.split(' ').count();
    let first = title.split(' ').next().unwrap_or("");
    let raws = after
        .split_whitespace()
        .skip_while(|raw| strip(raw) != first)
        .take(count);
    // Up to two words after a comma read as a second title. A longer tail is a
    // subtitle: "Amazing Grace, My Chains Are Gone".
    raws.enumerate().any(|(at, raw)| {
        let inside = at + 1 < count;
        // "Oh, come" is how "O Come" is written down when it is said.
        let calls = at == 0 && is_any(&strip(raw), &["o", "oh"]);
        inside && (count - at - 1 <= 2 && raw.ends_with(',') && !calls || at > 0 && addresses(&strip(raw)))
    })
}

/// `rest` without the fillers, hedges and words of address it opens with, and
/// whether one of them hedges, and how many there were.
pub(super) fn skip_asides(mut rest: &str) -> (&str, bool, usize) {
    let (mut hedged, mut count) = (false, 0);
    while let Some(word) = rest
        .split(|ch: char| !word_char(ch))
        .find(|word| !word.is_empty())
    {
        if !(is_any(word, FILLER) || is_any(word, TITLE_HEDGES) || addresses(word)) {
            break;
        }
        hedged |= is_any(word, TITLE_HEDGES);
        count += 1;
        let at = rest.find(word).unwrap_or(0) + word.len();
        rest = rest[at..].trim_start_matches(|ch: char| !word_char(ch));
    }
    (rest, hedged, count)
}

/// Whether `rest`, said after a title, is only fillers, hedges and words of
/// address with at least one of them. Gives whether one of them hedges.
pub(super) fn aside_after(rest: &str) -> Option<bool> {
    let (left, hedged, count) = skip_asides(rest);
    // "Amazing Grace, church." ends the sentence, so nothing is left to wait for.
    let closed = rest.trim_end().ends_with(['.', '!', '?']);
    (left.trim().is_empty() && count > 0 && (hedged || !closed || count > 1)).then_some(hedged)
}

/// Whether a fragment after a title opens with a hedge, or a filler and then
/// another title, so the title before it can't queue.
pub(super) fn hedges_title(text: &str) -> bool {
    let first = text
        .split(|ch: char| !word_char(ch))
        .find(|word| !word.is_empty());
    first.is_some_and(|word| {
        is_any(word, TITLE_HEDGES)
            || (is_any(word, FILLER) || addresses(word)) && doubts_title(text)
    })
}

/// Whether what follows a title puts it in doubt: a hedge like "possibly", or
/// a second title with at most a few words between that explain nothing, as
/// in "Amazing Grace, um, Blessed Assurance". Capitals right after the title
/// are a name or the first line ("Pastor Mensah will lead", "O Lord My God"),
/// so only a gap before them casts doubt. A full stop ends the look.
pub(super) fn doubts_title(rest: &str) -> bool {
    let mut others = 0;
    let mut gap: Vec<String> = Vec::new();
    let mut capitals = 0;
    let mut seen_capital = false;
    let mut words = rest.split_whitespace().take(6).peekable();
    while let Some(word) = words.next() {
        let bare = word.trim_matches(|ch: char| !word_char(ch));
        if !bare.is_empty() {
            if is_any(bare, TITLE_HEDGES) {
                return true;
            }
            // "by John Newton" names the author, where "by the way" is an aside.
            let author = is_any(bare, &["by"])
                && words
                    .peek()
                    .is_some_and(|next| next.starts_with(char::is_uppercase));
            // "now Brother Kofi will lead" starts a new sentence, so no second
            // title. A word of address is an aside between two titles instead.
            if author
                || !addresses(bare) && (is_any(bare, NOT_GOING_ON) || is_any(bare, SENTENCE_STARTS))
            {
                return false;
            }
            if bare.starts_with(char::is_uppercase) && !addresses(bare) {
                seen_capital = true;
                capitals += 1;
                if capitals == 2 && !gap.is_empty() {
                    return !explained_gap(&tokenize(&gap.join(" ")), false);
                }
            } else {
                capitals = 0;
                if !seen_capital {
                    gap.push(bare.to_lowercase());
                }
                others += 1;
                if others > 3 {
                    return false;
                }
            }
        }
        if word.ends_with(['.', '!', '?', ';']) {
            return false;
        }
    }
    false
}

/// Whether a fragment finishes the title `carry` left open at the end of the
/// last one: `Some(true)` for "Thou Art" after "How Great", `Some(false)` for
/// "together.", "let us pray", a line of lyrics or the title said again, and
/// `None` when it can't tell. After "Holy", a lowercase "holy holy" may be the
/// rest of the title or a lyric, so "Holy" mustn't queue on its own.
pub(super) fn continues_title(carry: &str, text: &str) -> Option<bool> {
    let clause = text
        .split(['.', ',', '!', '?', ';'])
        .next()
        .unwrap_or_default();
    let words: Vec<&str> = clause
        .split_whitespace()
        .filter(|word| !is_any(word, FILLER))
        .collect();
    let Some(first) = words.first() else {
        return Some(false);
    };
    let capital = |word: &str| word.chars().next().is_some_and(char::is_uppercase);
    // "3 times" counts the title's verses, so the title was whole.
    if first.starts_with(|ch: char| ch.is_ascii_digit())
        || words.join(" ").eq_ignore_ascii_case(carry)
        || words.iter().all(|word| is_any(word, TITLE_TRAILING_FILLER))
        || is_any(first, NOT_TITLE_START)
        || is_any(first, NOT_GOING_ON)
        || is_any(first, SENTENCE_STARTS)
        || first.eq_ignore_ascii_case("instead")
    {
        return Some(false);
    }
    let open = ends_on_joining_word(carry);
    let carried = carry.split(' ').count();
    // "What A" can only go on, however long the rest: "Friend We Have In Jesus".
    if open && capital(carry) {
        return Some(true);
    }
    // A whole capitalised title then a line of lyrics: "How Great Thou Art"
    // then "O Lord my God, when I in awesome wonder".
    if capital(carry) && carried > 2 && starts_a_lyric_line(text) {
        return Some(false);
    }
    // Lowercase gives no clue where a title ends, so only a word or two can
    // finish one: "how great" then "thou art", not "how sweet the sound". A
    // single capitalised word, as in "Holy" then "Spirit You Are Welcome Here",
    // can take a whole title, but if it overflows, "Holy" can't be sure.
    let room = match (capital(carry), carried) {
        (false, _) => 2,
        (true, 1) => PENDING_TITLE_MAX_WORDS - 1,
        (true, _) => 4,
    };
    if words.len() > room {
        return if capital(carry) && carried == 1 {
            None
        } else {
            Some(false)
        };
    }
    if !capital(carry) || open {
        return Some(true);
    }
    if !capital(first) {
        return None;
    }
    // A title heard in capitals goes on in capitals: "We Have in Jesus", not
    // "Jesus is mine" or "Somebody shout Amen".
    Some(words.iter().all(|word| capital_or_short(word)))
}

/// `title` without a correction marker that ends it, or `None`.
pub(super) fn without_trailing_marker(title: &str) -> Option<&str> {
    let tokens = tokenize(title);
    (1..tokens.len())
        .rev()
        .take(6)
        .find(|&at| {
            let run = marker_run_with(&tokens, at, Bare::AtEnd);
            run > 0 && at + run >= tokens.len()
        })
        .map(|at| title[..tokens[at].start].trim_end())
}

/// `text` with the correction it opens with cut off ("no sorry, X" gives "X"), or
/// `None` when it doesn't open with one. "No" and "wait" only count when a pause or
/// another correction word follows, and "not" only before "that" or "this".
pub(super) fn strip_correction(text: &str) -> Option<(&str, bool)> {
    let tokens = tokenize(text);
    let end = correction_end(&tokens)?;
    Some((
        tokens
            .get(end.taken)
            .map_or("", |token| &text[token.start..]),
        end.took_back,
    ))
}

/// How many tokens of `tokens` a correction at its start takes, or `None`, and
/// whether it took the song back ("maybe not now").
fn correction_end(tokens: &[Token<'_>]) -> Option<CorrectionEnd> {
    let pause = |at: usize| tokens.get(at).is_none_or(is_pause);
    let is_next = |at: usize, words: &[&str]| tokens.get(at).is_some_and(|t| t.is_any(words));
    let mut at = 0;
    let mut said = false;
    let mut back = false;
    let mut switched = false;
    while let Some(token) = tokens.get(at) {
        let hedge = hedge_len(&tokens[at..]);
        back |= take_back_len(&tokens[at..]) > 0;
        switched |= phrase_len(&tokens[at..], SWITCHES) > 0 && token.is_word("on");
        let phrase = correction_phrase_len(tokens, at);
        // "hmm, maybe not": the pause is part of the hedge.
        let comma = usize::from(tokens.get(at + 1).is_some_and(|t| t.kind == Kind::Comma));
        let after_pause = token.is_any(FILLER)
            && tokens
                .get(at + 1 + comma..)
                .is_some_and(|rest| hedge_len(rest) > 0);
        let run = marker_run(tokens, at);
        let take = if is_pause(token) {
            usize::from(said)
        } else if hedge > 0 {
            hedge
        } else if run > 0 {
            run
        } else if phrase > 0 {
            phrase
        } else if after_pause || token.is_any(CORRECTION_WORDS) {
            1
        } else if token.is_word("i") && is_next(at + 1, &["mean", "meant"]) {
            2
        } else if token.is_any(&["no", "wait", "actually"])
            && (said
                || pause(at + 1)
                || is_next(at + 1, &["no", "not", "wait", "actually"])
                || is_next(at + 1, CORRECTION_WORDS))
            || token.is_word("not") && (said || is_next(at + 1, &["that", "this"]))
        {
            1
        } else if said
            && token.is_any(&["that", "this"])
            && tokens.get(at + 1).is_some_and(|t| t.is_word("one"))
        {
            2
        // "my bad, it's Blessed Assurance": the "it's" is not part of the title.
        // A capital "It's" or "It Is" starts the title, as in "It Is Well".
        } else if said && token.is_any(&["it's", "it’s", "its"]) && lowercase(token) {
            1
        } else if said && token.is_word("it") && is_next(at + 1, &["is"]) && lowercase(token) {
            2
        } else {
            0
        };
        if take == 0 {
            break;
        }
        // "On second thought, no" takes the song back.
        back |= switched && token.is_any(&["no", "not"]);
        said = said || !is_pause(token);
        at += take;
    }
    // "Maybe not now, later" is all one take-back.
    if back
        && tokens[at..]
            .iter()
            .all(|token| is_pause(token) || token.is_any(HEDGE_TAIL))
    {
        at = tokens.len();
    }
    said.then_some(CorrectionEnd {
        taken: at,
        took_back: back,
    })
}

/// Whether a word token is written in lower case.
pub(super) fn lowercase(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word) if word.starts_with(char::is_lowercase))
}

/// Where a correction at the start of some tokens ends.
struct CorrectionEnd {
    taken: usize,
    /// A take-back was said, so words after it name no song on their own.
    took_back: bool,
}

/// What follows a title and a spoken correction, as in "Amazing Grace, sorry,
/// Blessed Assurance": the new title replaces the old one. Each correction is
/// read from the tokens already made, so a long chain costs one pass. The flag
/// is true when a take-back ("maybe not") ends it, and then the text is only
/// what came before the take-back.
pub(super) fn after_title_correction(after: &str) -> (&str, bool, bool) {
    let tokens = tokenize(after);
    let mut from = 0;
    let mut at = 1;
    // Where the words before `at` end, past the pauses that lead into it.
    let before = |at: usize| {
        let mut end = at;
        while end > 0 && is_pause(&tokens[end - 1]) {
            end -= 1;
        }
        tokens.get(end).map_or(after.len(), |token| token.start)
    };
    while at < tokens.len() {
        // "maybe not" and "on second thought" need no comma before them, when
        // said in lower case: "Amazing Grace maybe", where "Maybe" can be a title.
        let loose = tokens[at].is_any(HEDGE_FIRST)
            && (hedge_len(&tokens[at..]) > 0
                && after[tokens[at].start..].starts_with(char::is_lowercase)
                || phrase_len(&tokens[at..], &SWITCHES[..1]) > 0);
        if loose || is_pause(&tokens[at - 1]) {
            if let Some(end) = correction_end(&tokens[at..]) {
                let next = at + end.taken;
                // Words after a take-back name no song on their own.
                if end.took_back {
                    let start = tokens
                        .get(from)
                        .filter(|_| from > 0)
                        .map_or(0, |token| token.start);
                    return (&after[start..before(at).max(start)], true, false);
                }
                // A correction with nothing after it leaves the title alone.
                if next < tokens.len() {
                    from = next;
                    at = next + 1;
                    continue;
                }
            }
        }
        at += 1;
    }
    let rest = tokens
        .get(from)
        .filter(|_| from > 0)
        .map_or(after, |token| &after[token.start..]);
    (rest, false, from > 0)
}

/// A fragment that opens a line of lyrics rather than the rest of a title: a
/// comma with more after it, or longer than a title can be.
fn starts_a_lyric_line(text: &str) -> bool {
    text.split_once(',')
        .is_some_and(|(_, rest)| !rest.trim().is_empty())
        || text.split_whitespace().count() > TITLE_MAX_WORDS
}
