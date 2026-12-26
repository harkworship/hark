//! Reads one title out of the words after a cue: where it starts, where it ends, and the talk
//! that is cut off its tail.

use super::numbers::is_grouped_number;
use super::title_ends::{AFTER_TITLE_COMMA, AS_THE, NOT_GOING_ON, PENDING_FILLER};
use super::titles::{
    capital_or_short, song_part, NOT_TITLE_START, PENDING_TITLE_MAX_WORDS, TITLE_MAX_WORDS,
};
use super::words::{addresses, word_char, FILLER};
use crate::direct::parser::{among as is_any, defers, is_refusal_words, parse_spoken_number};

pub(super) const TITLE_LEADING_FILLER: &[&str] = &["is"];

pub(super) const TITLE_TRAILING_FILLER: &[&str] = &[
    "together", "now", "today", "again", "please", "everyone", "this", "morning", "evening",
    "tonight", "church", "my", "brethren", "twice", "loud", "louder",
];

/// "Our closing hymn will be" leads up to a title.
const WILL: &[&str] = &["will", "shall", "would"];

/// Lowercase function words that open talk, as in "after the announcements".
/// A capital straight after one can still start a title: "to God be the glory".
const LOWERCASE_TALK_OPENERS: &[&str] = &["to", "by", "after", "before", "in", "sung"];

/// Lowercase words that start talk rather than a title, as in "sing with all
/// your heart". In capitals they can start one.
const LOWERCASE_NOT_TITLE_START: &[&str] = &[
    "with",
    "something",
    "praises",
    "of",
    "for",
    "that",
    "again",
    "along",
    "unto",
    "as",
    "while",
    "first",
    "next",
    "later",
    "now",
    "together",
];

/// What can follow "it" in "let's sing it again", which is not a title.
const AFTER_IT: &[&str] = &["again", "one", "once", "more", "yet"];

/// Things a service leads into that aren't songs.
const NOT_TITLES: &[&str] = &[
    "a song",
    "a hymn",
    "a psalm",
    "to the Lord",
    "unto the Lord",
    "to God",
    "to him",
    "for us",
    "for you",
    "prayer",
    "a prayer",
    "worship",
    "it",
    "out loud",
    "along",
    "loud",
    "louder",
    "the hymn",
    "that hymn",
    "this hymn",
    "our hymn",
    "the song",
    "that song",
    "this song",
    "our song",
    "it with me",
    "it with us",
    "that",
];

/// The title `text` opens with, if there is one. `pending` says the cue came in an earlier
/// fragment, and `capital` that only a capital can start the title.
pub(super) fn read_title(text: &str, pending: bool, capital: bool) -> Option<String> {
    let text = after_cue(text)?;
    if let Some(words) = quoted_words(text) {
        return (words.len() <= PENDING_TITLE_MAX_WORDS)
            .then(|| checked_title(&words))
            .flatten();
    }
    let mut words = title_words(text, pending);
    if cannot_start_title(&words, capital, capital_no_opens_title(text))
        || pending && words.len() > PENDING_TITLE_MAX_WORDS
    {
        return None;
    }
    drop_trailing_filler(&mut words);
    drop_who_sings(&mut words);
    // "Our opening hymn is taken from" goes on in the next fragment.
    if words.iter().all(|word| matches!(*word, "is" | "taken" | "comes" | "coming" | "from" | "the")) {
        return None;
    }
    // "the second and third stanzas" is talk about the song, not a title.
    if words.iter().any(|word| song_part(word)) {
        return None;
    }
    drop_time(&mut words);
    let title = checked_title(&words)?;
    (!is_any(&title, NOT_TITLES) && !is_singing_talk(&title)).then_some(title)
}

/// The words of a title in quotes, up to one more than a title can have.
fn quoted_words(text: &str) -> Option<Vec<&str>> {
    let (opening, closing) = [('‘', '’'), ('“', '”'), ('«', '»'), ('"', '"'), ('\'', '\'')]
        .into_iter()
        .find(|(opening, _)| text.starts_with(*opening))?;
    // "'Tis So Sweet" opens with an apostrophe, not a quote.
    let (quoted, _) = text[opening.len_utf8()..].split_once(closing)?;
    let mut words: Vec<&str> = quoted
        .split_whitespace()
        .take(PENDING_TITLE_MAX_WORDS + 1)
        .collect();
    if let Some(last) = words.last_mut() {
        *last = last.trim_end_matches(['.', ',', '!', '?', ';']);
    }
    Some(words)
}

/// The words from where the title starts to where it ends, talk said after it included.
fn title_words(text: &str, pending: bool) -> Vec<&str> {
    let (cap, leading) = if pending {
        (PENDING_TITLE_MAX_WORDS + 1, PENDING_FILLER)
    } else {
        (TITLE_MAX_WORDS, TITLE_LEADING_FILLER)
    };
    let mut words = Vec::new();
    let mut raws = text.split_whitespace().peekable();
    let mut previous = "";
    let mut single_quoted = false;
    while let Some(mut raw) = raws.next() {
        if words.is_empty() {
            // A quote with no partner: "let's sing “Amazing Grace" or «Amazing Grace».
            single_quoted = raw.starts_with('‘');
            raw = raw.trim_start_matches(['“', '‘', '«', '"']);
        }
        let word = raw.trim_end_matches(['.', ',', '!', '?', ';', '”', '»', '"']);
        let word = if single_quoted {
            word.trim_end_matches('’')
        } else {
            word
        };
        if words.is_empty() {
            if points_ahead(raw, word) {
                continue;
            }
            // "Our closing hymn will be Amazing Grace", where "Be Thou My
            // Vision" keeps its "Be".
            let will =
                is_any(word, WILL) || word.eq_ignore_ascii_case("be") && is_any(previous, WILL);
            previous = word;
            if will {
                continue;
            }
        }
        let next = raws
            .peek()
            .map(|next| next.trim_end_matches(['.', ',', '!', '?', ';']));
        if ends_before(&words, word, next) {
            break;
        }
        if !(word.is_empty() || words.is_empty() && is_any(word, leading)) {
            words.push(word);
        }
        let stops = raw != word && !raw.ends_with(',');
        if words.len() == cap || stops || ends_at_comma(&words, raw, next, raws.clone()) {
            break;
        }
    }
    words
}

/// Whether a word before the title is only a filler, or points at the title: "Let us sing
/// this, Blessed Assurance". "Let's sing it, Blessed Assurance" has no "it" in the title.
fn points_ahead(raw: &str, word: &str) -> bool {
    raw.is_empty()
        || matches!(raw, "this," | "that," | "it," | "one,")
        || is_any(word, FILLER)
        || word == "it" && raw.ends_with(',')
}

/// Whether the title in `words` is over before `word`.
fn ends_before(words: &[&str], word: &str, next: Option<&str>) -> bool {
    if words.is_empty() {
        return false;
    }
    let as_the = is_any(word, &["as"]) && next.is_some_and(|next| is_any(next, AS_THE));
    // "Amazing Grace by John Newton" names the author, not more title.
    let author = words.len() > 1
        && is_any(word, &["by"])
        && next.is_some_and(|next| next.starts_with(char::is_uppercase));
    // "Amazing Grace — um" and "Amazing Grace and then Blessed Assurance"
    // end the title at the dash or the "and then".
    let dash = word.chars().all(|ch| matches!(ch, '-' | '–' | '—'));
    let then = word == "then" || is_any(word, &["and"]) && next == Some("then");
    // "Great Is Thy Faithfulness O God my Father": a capital O after the
    // first words of a title opens the lyric line.
    let lyric = word == "O" && words.len() >= 3;
    as_the || author || dash || then || lyric
}

/// Whether the title in `words` ends on the comma after its last word: "To God Be the Glory,
/// great things He hath done".
fn ends_at_comma<'a>(
    words: &[&str],
    raw: &str,
    next: Option<&str>,
    rest: impl Iterator<Item = &'a str>,
) -> bool {
    let title_case = || words.len() > 1 && words.iter().all(|word| capital_or_short(word));
    raw.ends_with(',')
        && next.is_some_and(|next| {
            is_any(next, AFTER_TITLE_COMMA)
                || title_case()
                    && (words.len() >= 3
                        || !next.starts_with(char::is_uppercase)
                        || lyric_run(rest))
        })
}

/// Cuts "together" or "this morning" off the end. A capital keeps "Morning" in "Some Glad
/// Morning", where "together" after a title is said in lowercase.
fn drop_trailing_filler(words: &mut Vec<&str>) {
    while words.last().is_some_and(|word| {
        is_any(word, TITLE_TRAILING_FILLER)
            && (!word.starts_with(char::is_uppercase) || addresses(word))
    }) {
        words.pop();
    }
}

/// Cuts who it is sung for or with off the end.
fn drop_who_sings(words: &mut Vec<&str>) {
    // "As Saints of Old for us": who it is sung for is no part of the title. "Abide with Me"
    // and "God Himself Is With Us" keep their "with".
    if let [_, _, .., "for", whom] = words[..] {
        if whom.starts_with(char::is_lowercase) && is_any(whom, &["us", "you", "me", "them", "all"])
        {
            words.truncate(words.len() - 2);
        }
    }
    // "Amazing Grace with me" asks the room to join, where "Abide with me" and "Jesus Walk
    // With Me" keep theirs: only a lowercase "with" after a title in title case goes.
    if let [ref head @ .., "with", "me" | "us" | "everyone" | "everybody"] = words[..] {
        let capitals = head
            .iter()
            .filter(|word| word.starts_with(char::is_uppercase))
            .count();
        if capitals >= 2 && head.iter().all(|word| capital_or_short(word)) {
            words.truncate(words.len() - 2);
        }
    }
}

/// Cuts a time off the end: "Amazing Grace next week" names the song, and the time is not part
/// of it. "Holds Tomorrow" is the end of a title, where "grace tomorrow" is a time said after.
fn drop_time(words: &mut Vec<&str>) {
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    let time = defers(&lower)
        .filter(|&at| at > 0)
        .filter(|&at| !words[at].starts_with(char::is_uppercase));
    let Some(at) = time else {
        return;
    };
    words.truncate(at);
    while words
        .last()
        .is_some_and(|word| is_any(word, &["at", "in", "on", "for", "the"]))
    {
        words.pop();
    }
}

/// What follows a cue, with leading space and punctuation cut. A comma
/// straight after the cue, then a new sentence, as in "as we sing, let us
/// give our offering", leaves no title.
fn after_cue(text: &str) -> Option<&str> {
    let trimmed = text.trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, ':' | ','));
    let new_sentence = text[..text.len() - trimmed.len()].contains(',')
        && trimmed
            .split(|ch: char| !word_char(ch))
            .find(|word| !word.is_empty())
            .is_some_and(|word| is_any(word, NOT_GOING_ON));
    (!new_sentence).then_some(trimmed)
}

/// "sing to God a new song" and "sing in the spirit" are talk. Capitals can
/// still name a hymn, as in "To God Be the Glory".
fn is_singing_talk(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    !title.starts_with(char::is_uppercase)
        && (lower.ends_with("a new song") || matches!(&*lower, "in the spirit" | "in tongues"))
}

/// The words up to the next punctuation read like lyrics, not a title: "Jesus
/// is mine" after "Blessed Assurance,", where "Thou Fount of Every Blessing"
/// after "Come," is still the title.
fn lyric_run<'a>(raws: impl Iterator<Item = &'a str>) -> bool {
    for raw in raws.take(PENDING_TITLE_MAX_WORDS) {
        let word = raw.trim_end_matches(['.', ',', '!', '?', ';']);
        if !capital_or_short(word) {
            return true;
        }
        if word != raw {
            return false;
        }
    }
    false
}

/// "No Longer Slaves" and "Not What My Hands Have Done": a capital "No" or "Not"
/// with a space after it and two more capitals opens a title. "No, How Great" and
/// "no sorry, X" are corrections.
fn capital_no_opens_title(text: &str) -> bool {
    let mut words = text.split_whitespace();
    words
        .next()
        .is_some_and(|first| first == "No" || first == "Not")
        && words
            .take(2)
            .filter(|word| word.starts_with(char::is_uppercase))
            .count()
            == 2
}

fn cannot_start_title(words: &[&str], capital: bool, no_title: bool) -> bool {
    // "10,000 Reasons" counts as capitalised by its second word.
    let lead = match words {
        [first, second, ..] if is_grouped_number(first) => second,
        [first, ..] => first,
        [] => return true,
    }
    .trim_start_matches(['\'', '’']);
    let lowercase = !lead.starts_with(char::is_uppercase);
    is_any(words[0], NOT_TITLE_START) && !no_title
        || (capital && lowercase)
        || (lowercase
            && (is_any(lead, LOWERCASE_NOT_TITLE_START)
                // "joyfully unto the Lord" is an adverb, where "holy" is a title.
                || lead.len() > 4 && lead.to_ascii_lowercase().ends_with("ly")
                || is_any(lead, LOWERCASE_TALK_OPENERS)
                    && !words.get(1).is_some_and(|word| word.starts_with(char::is_uppercase))
                || is_any(lead, &["from"]) && words.get(1).is_some_and(|w| is_any(w, &["our"]))
                || is_any(lead, &["like"]) && words.get(1).is_some_and(|w| is_any(w, &["we"]))
                || is_any(lead, &["it"])
                    && words.get(1).is_some_and(|word| is_any(word, AFTER_IT))))
        || words
            .iter()
            .take(3)
            .any(|word| is_any(word, &["page", "pages"]))
}

fn checked_title(words: &[&str]) -> Option<String> {
    let lead = usize::from(words.len() > 1 && is_grouped_number(words[0]));
    if words[lead..]
        .iter()
        .any(|word| word.bytes().any(|byte| byte.is_ascii_digit()))
        || words.iter().all(|word| parse_spoken_number(word).is_some())
    {
        return None;
    }
    if is_refusal_words(words) {
        return None;
    }
    let title = words.join(" ");
    (title.chars().take(4).count() == 4).then_some(title)
}
