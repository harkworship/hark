//! Reads a song title out of the words after a cue.

use super::cues::{names_no_song_part, SINGERS, SINGER_TITLES};
use super::numbers::is_grouped_number;
use super::pending::PendingKind;
use super::take_backs::ends_on_switch;
use super::title_ends::{
    aside_after, crosses_aside, doubts_title, without_trailing_marker, AFTER_TITLE_COMMA, AS_THE,
    NOT_GOING_ON, PENDING_FILLER,
};
use super::words::{addresses, snippet_window, word_char, FILLER};
use super::{SongQuery, TitleCandidate};
use crate::direct::detector::{last_sentence, points_back};
use crate::direct::parser::{
    among as is_any, defers, ends_on_correction, is_refusal_words, parse_spoken_number, puts_off,
    tokenize, unfinished, Kind, PutOff, Token, ADDRESS_WORDS,
};

pub(super) const TITLE_MAX_WORDS: usize = 8;

pub(super) const PENDING_TITLE_MAX_WORDS: usize = 8;

pub(super) const TITLE_LEADING_FILLER: &[&str] = &["is"];

pub(super) const TITLE_TRAILING_FILLER: &[&str] = &[
    "together", "now", "today", "again", "please", "everyone", "this", "morning", "evening",
    "tonight", "church", "my", "brethren", "twice", "loud", "louder",
];

/// Parts of a song, as in "sing the first verse" or "the chorus again".
const SONG_PARTS: &[&str] = &["verse", "verses", "chorus", "stanza", "refrain", "bridge"];

/// Words that open the next sentence after a held call to sing, so what they
/// open is talk and not a title. Words like "we" or "turn" can start a song,
/// so those stay a card.
pub(super) const SENTENCE_STARTS: &[&str] = &[
    "let",
    "let's",
    "let’s",
    "amen",
    "hallelujah",
    "halleluyah",
    "alleluia",
    "everyone",
    "everybody",
    "church",
    "please",
    "ushers",
    "okay",
    "alright",
];

/// "Praise the Lord" or "Thank you" after a held cue is an exclamation, not a song.
pub(super) const EXCLAMATIONS: &[&str] = &[
    "praise the lord",
    "praise god",
    "praise him",
    "praise jesus",
    "thank you",
    "thanks",
];

/// Words a title can't end on, as in "Great Is" or "Rock of".
const JOINING_WORDS: &[&str] = &[
    "is", "of", "the", "and", "my", "thy", "to", "a", "in", "be", "o", "at", "with", "for", "your",
];

/// A title can't start with these. "Hymn number" after "let us sing" is a
/// number still coming, and "and then we pray" is the next sentence.
pub(super) const NOT_TITLE_START: &[&str] = &[
    "hymn", "hymns", "hymnal", "hymnals", "mhb", "number", "no", "page", "and", "then", "so",
    "but", "about", "please", "can", "could", "would", "not", "pray", "kneel",
];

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

/// "Let's sing way maker instead" carries its own cue, so the title it names is cued.
pub(super) fn cue_instead(found: Vec<SongQuery>, text: &str) -> Vec<SongQuery> {
    if !found
        .iter()
        .any(|query| matches!(query, SongQuery::Title(_)))
    {
        return found;
    }
    let tokens = tokenize(text);
    if !sings(&tokens) || puts_off(&tokens) != Some(PutOff::Instead) {
        return found;
    }
    found
        .into_iter()
        .map(|query| match query {
            SongQuery::Title(title) => SongQuery::Title(TitleCandidate {
                cued: true,
                ..title
            }),
            other => other,
        })
        .collect()
}

/// Whether a fragment opens with its own call to sing: "let's sing", "we will sing",
/// "make we sing".
fn sings(tokens: &[Token<'_>]) -> bool {
    let mut words = tokens
        .iter()
        .filter(|token| matches!(token.kind, Kind::Word(_)));
    let verb = |token: Option<&Token<'_>>| token.is_some_and(|word| word.is_word("sing"));
    match words.next() {
        Some(first) if first.is_any(&["let's", "let’s", "we'll", "we’ll"]) => {
            verb(words.next())
        }
        Some(first) if first.is_any(&["let", "we", "make"]) => {
            words
                .next()
                .is_some_and(|second| second.is_any(&["us", "will", "we"]))
                && verb(words.next())
        }
        _ => false,
    }
}

/// Words that put an item off or point at one without naming it: a title made only of them
/// ("instead", "one moment", "the next one") is no title.
const NO_TITLE: &[&str] = &[
    "instead", "one", "moment", "minute", "minutes", "second", "the", "a", "an", "next", "third",
    "first", "last", "another", "other", "this", "that", "verse", "hymn", "number", "song",
    "small", "time", "please", "na",
];

/// Cuts the call words ("we'll do", "make we sing", "na") off the front of a title, and drops
/// a title that only says put-off or pointing words.
pub(super) fn tidy_titles(found: Vec<SongQuery>) -> Vec<SongQuery> {
    found
        .into_iter()
        .filter_map(|query| {
            let SongQuery::Title(mut title) = query else {
                return Some(query);
            };
            let words: Vec<&str> = title.text.split_whitespace().collect();
            let lead = |at: usize| {
                words
                    .get(at)
                    .map(|w| w.to_lowercase().replace('’', "'"))
                    .unwrap_or_default()
            };
            // Only a real call goes: the lead words up to and including sing/do/play, or a
            // lone "na". Whatever follows the verb is the title, even "Let Us Love".
            let verb = (1..4.min(words.len())).find(|&at| {
                matches!(lead(at).as_str(), "sing" | "do" | "play")
                    && (0..at).all(|i| {
                        matches!(
                            lead(i).as_str(),
                            "we'll" | "make" | "let's" | "let" | "us" | "na" | "we"
                        )
                    })
            });
            let skipped = match verb {
                Some(at) if at + 1 < words.len() => at + 1,
                _ if lead(0) == "na" && words.len() > 1 => 1,
                _ => 0,
            };
            let rest = &words[skipped..];
            let plain = |word: &&str| {
                word.to_lowercase()
                    .trim_matches(|c: char| !c.is_alphanumeric())
                    .to_owned()
            };
            // "Three hymn fifteen" and "three hymns" count hymns. They name none.
            let counts = rest
                .iter()
                .any(|word| matches!(plain(word).as_str(), "hymn" | "hymns"));
            let junk = rest.iter().map(plain).all(|word| {
                NO_TITLE.contains(&word.as_str())
                    || counts && (word == "hymns" || parse_spoken_number(&word).is_some())
            });
            if junk {
                return None;
            }
            if skipped > 0 {
                title.text = rest.join(" ");
            }
            Some(SongQuery::Title(title))
        })
        .collect()
}

pub(super) fn title_query(text: String, cued: bool, snippet: String) -> SongQuery {
    // "It Is Well instead": the word is no part of the title.
    let text = match text.rsplit_once(' ') {
        Some((title, last)) if last.eq_ignore_ascii_case("instead") => title.to_owned(),
        _ => text,
    };
    SongQuery::Title(TitleCandidate {
        text,
        cued,
        snippet,
        whole: false,
    })
}

#[allow(clippy::too_many_lines)] // one scan of the words decides where the title ends
pub(super) fn read_title(text: &str, pending: bool, capital: bool) -> Option<String> {
    let text = after_cue(text)?;
    if let Some((opening, closing)) = [('‘', '’'), ('“', '”'), ('«', '»'), ('"', '"'), ('\'', '\'')]
        .into_iter()
        .find(|(opening, _)| text.starts_with(*opening))
    {
        // "'Tis So Sweet" opens with an apostrophe, not a quote.
        if let Some((quoted, _)) = text[opening.len_utf8()..].split_once(closing) {
            let mut words: Vec<&str> = quoted
                .split_whitespace()
                .take(PENDING_TITLE_MAX_WORDS + 1)
                .collect();
            if let Some(last) = words.last_mut() {
                *last = last.trim_end_matches(['.', ',', '!', '?', ';']);
            }
            return (words.len() <= PENDING_TITLE_MAX_WORDS)
                .then(|| checked_title(&words))
                .flatten();
        }
    }
    let mut words = Vec::new();
    let cap = if pending {
        PENDING_TITLE_MAX_WORDS + 1
    } else {
        TITLE_MAX_WORDS
    };
    let leading = if pending {
        PENDING_FILLER
    } else {
        TITLE_LEADING_FILLER
    };
    let mut raws = text.split_whitespace().peekable();
    let mut previous = "";
    let mut single_quoted = false;
    while let Some(raw) = raws.next() {
        // A quote with no partner: "let's sing “Amazing Grace" or «Amazing Grace».
        let raw = if words.is_empty() {
            let bare = raw.trim_start_matches(['“', '‘', '«', '"']);
            single_quoted = raw.starts_with('‘');
            if bare.is_empty() {
                continue;
            }
            bare
        } else {
            raw
        };
        // "Let us sing this, Blessed Assurance": "this," points at the title.
        if words.is_empty() && matches!(raw, "this," | "that," | "it," | "one,") {
            continue;
        }
        let word = raw.trim_end_matches(['.', ',', '!', '?', ';', '”', '»', '"']);
        let word = if single_quoted {
            word.trim_end_matches('’')
        } else {
            word
        };
        // "Let's sing it, Blessed Assurance" has no "it" in the title.
        if words.is_empty() && (is_any(word, FILLER) || word == "it" && raw.ends_with(',')) {
            continue;
        }
        // "Our closing hymn will be Amazing Grace", where "Be Thou My
        // Vision" keeps its "Be".
        if words.is_empty()
            && (is_any(word, &["will", "shall", "would"])
                || word.eq_ignore_ascii_case("be") && is_any(previous, &["will", "shall", "would"]))
        {
            previous = word;
            continue;
        }
        previous = word;
        let next = raws
            .peek()
            .map(|next| next.trim_end_matches(['.', ',', '!', '?', ';']));
        if !words.is_empty()
            && is_any(word, &["as"])
            && next.is_some_and(|next| is_any(next, AS_THE))
        {
            break;
        }
        // "Amazing Grace by John Newton" names the author, not more title.
        if words.len() > 1
            && is_any(word, &["by"])
            && next.is_some_and(|next| next.starts_with(char::is_uppercase))
        {
            break;
        }
        // "Amazing Grace — um" and "Amazing Grace and then Blessed Assurance"
        // end the title at the dash or the "and then".
        if !words.is_empty()
            && (word.chars().all(|ch| matches!(ch, '-' | '–' | '—'))
                || word == "then"
                || is_any(word, &["and"]) && next.is_some_and(|next| next == "then"))
        {
            break;
        }
        // "Great Is Thy Faithfulness O God my Father": a capital O after the
        // first words of a title opens the lyric line.
        if word == "O" && words.len() >= 3 {
            break;
        }
        if !(word.is_empty() || words.is_empty() && is_any(word, leading)) {
            words.push(word);
        }
        // "To God Be the Glory, great things He hath done" stops at the comma.
        let title_case = words.len() > 1 && words.iter().all(|word| capital_or_short(word));
        let comma_ends = raw.ends_with(',')
            && next.is_some_and(|next| {
                is_any(next, AFTER_TITLE_COMMA)
                    || title_case
                        && (words.len() >= 3
                            || !next.starts_with(char::is_uppercase)
                            || lyric_run(raws.clone()))
            });
        if words.len() == cap || (raw != word && !raw.ends_with(',')) || comma_ends {
            break;
        }
    }
    if words.is_empty() || cannot_start_title(&words, capital, capital_no_opens_title(text)) {
        return None;
    }
    if pending && words.len() > PENDING_TITLE_MAX_WORDS {
        return None;
    }
    // A capital keeps "Morning" in "Some Glad Morning", where "together" after a title is said
    // in lowercase.
    while words.last().is_some_and(|word| {
        is_any(word, TITLE_TRAILING_FILLER)
            && (!word.starts_with(char::is_uppercase) || addresses(word))
    }) {
        words.pop();
    }
    // "As Saints of Old for us": who it is sung for is no part of the title. "Abide with Me"
    // and "God Himself Is With Us" keep their "with".
    if let [_, _, .., to, whom] = words[..] {
        let lower = |word: &str| word.starts_with(char::is_lowercase);
        if lower(to)
            && lower(whom)
            && to == "for"
            && is_any(whom, &["us", "you", "me", "them", "all"])
        {
            words.truncate(words.len() - 2);
        }
    }
    // "Amazing Grace with me" asks the room to join, where "Abide with me" and "Jesus Walk
    // With Me" keep theirs: only a lowercase "with" after a title in title case goes.
    if let [ref head @ .., "with", whom] = words[..] {
        let capitals = head
            .iter()
            .filter(|word| word.starts_with(char::is_uppercase))
            .count();
        if capitals >= 2
            && head.iter().all(|word| capital_or_short(word))
            && matches!(whom, "me" | "us" | "everyone" | "everybody")
        {
            words.truncate(words.len() - 2);
        }
    }
    // "the second and third stanzas" is talk about the song, not a title.
    if words.iter().any(|word| song_part(word)) {
        return None;
    }
    // "Amazing Grace next week" names the song, and the time is not part of it.
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    // "Holds Tomorrow" is the end of a title, where "grace tomorrow" is a time said after one.
    let time = |at: &usize| !words[*at].starts_with(char::is_uppercase);
    if let Some(at) = defers(&lower).filter(|&at| at > 0).filter(time) {
        words.truncate(at);
        while words
            .last()
            .is_some_and(|word| is_any(word, &["at", "in", "on", "for", "the"]))
        {
            words.pop();
        }
    }
    let title = checked_title(&words)?;
    (!is_any(&title, NOT_TITLES) && !is_singing_talk(&title)).then_some(title)
}

pub(super) fn title_queries(titles: Vec<(String, bool)>, text: &str) -> Vec<SongQuery> {
    let snippet = snippet_window(text);
    titles
        .into_iter()
        .map(|(title, cued)| title_query(title, cued, snippet.clone()))
        .collect()
}

/// Whether a lowercase time phrase ("next week", "tomorrow") starts in the last word of a title
/// of `count` words, or right after it. A capitalised one is part of a title ("I Know Who
/// Holds Tomorrow"), and one further on is a lyric or talk ("I can face tomorrow").
fn time_follows(text: &str, count: usize) -> bool {
    let words = text.split(|ch: char| !word_char(ch));
    let raw: Vec<&str> = words.filter(|word| !word.is_empty()).collect();
    let lower: Vec<String> = raw.iter().map(|word| word.to_lowercase()).collect();
    let lower: Vec<&str> = lower.iter().map(String::as_str).collect();
    defers(&lower).is_some_and(|at| {
        (count.saturating_sub(1)..=count).contains(&at) && !raw[at].starts_with(char::is_uppercase)
    })
}

/// "verse", "chorus" or "stanzas": a part of a song.
pub(super) fn song_part(word: &str) -> bool {
    let single = word.strip_suffix("es").or_else(|| word.strip_suffix('s'));
    is_any(word, SONG_PARTS) || single.is_some_and(|single| is_any(single, SONG_PARTS))
}

/// Whether what follows a title takes it back or puts it in the past: "Amazing Grace, we won't
/// sing it today". Said of a part of the song ("we're not singing the last verse"), a refusal
/// is not one of the song. A title is read here as a hymn number is, by [`points_back`]. Only
/// the refusal's own clause says which part: "we won't sing it, the choir does the verses" is
/// still a refusal.
pub(super) fn title_refused(after: &str) -> bool {
    let clause = last_sentence(after)
        .split(',')
        .map(str::trim)
        .find(|part| !part.is_empty());
    points_back("", after, false)
        && !clause
            .unwrap_or("")
            .split(|ch: char| !word_char(ch))
            .any(song_part)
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

/// What follows a few words about the song, as in "that old song, Softly and Tenderly" or
/// "the hymn of the month: Great Is Thy Faithfulness". The words have to name a song and the
/// title after them has to start with a capital, so "that old song, Brother Kwame" and "that
/// classic, you know the one" name no title.
pub(super) fn described_title(after: &str) -> Option<&str> {
    const OPENS: &[&str] = &[
        "that", "the", "our", "this", "my", "a", "an", "one", "another", "his", "her", "their",
    ];
    const SONG_NOUNS: &[&str] = &[
        "song",
        "hymn",
        "chorus",
        "classic",
        "favourite",
        "favorite",
        "anthem",
        "tune",
        "selection",
        "number",
        "piece",
    ];
    let at = after.find([',', ':'])?;
    let words: Vec<&str> = after[..at].split_whitespace().collect();
    let plain = |word: &&str| {
        word.chars()
            .all(|ch| ch.is_lowercase() || ch == '\'' || ch == '-')
    };
    if words.is_empty()
        || words.len() > 6
        || !is_any(words[0], OPENS)
        || !words.iter().all(plain)
        || !words.iter().any(|word| is_any(word, SONG_NOUNS))
    {
        return None;
    }
    let rest = &after[at + 1..];
    let first = rest
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '\''))
        .find(|w| !w.is_empty())?;
    // "O" opens many titles, where "Brother" or "church" speaks to someone.
    let speaks_to = is_any(first, SINGER_TITLES)
        || is_any(first, SINGERS)
        || !first.eq_ignore_ascii_case("o") && is_any(first, ADDRESS_WORDS);
    (first.starts_with(char::is_uppercase) && !speaks_to && !names_no_song_part(rest))
        .then_some(rest)
}

pub(super) fn capital_or_short(word: &str) -> bool {
    word.len() <= 3 || word.starts_with(char::is_uppercase)
}

/// "sing Great Is" then "Thy Faithfulness": a title that stops on a joining
/// word with no closing punctuation waits a fragment for the rest.
pub(super) fn cut_short(text: &str, title: &str) -> bool {
    text.trim_end().ends_with(char::is_alphanumeric) && ends_on_joining_word(title)
}

pub(super) fn ends_on_joining_word(title: &str) -> bool {
    title
        .rsplit(' ')
        .next()
        .is_some_and(|word| is_any(word, JOINING_WORDS))
}

/// The title reaches the end of a fragment with no closing punctuation, so
/// the sentence, and maybe the title, goes on in the next one.
pub(super) fn runs_to_end(text: &str, title: &str) -> bool {
    let text = text.trim_end();
    text.ends_with(char::is_alphanumeric)
        && text
            .rsplit(char::is_whitespace)
            .next()
            .zip(title.rsplit(' ').next())
            .is_some_and(|(said, last)| said.eq_ignore_ascii_case(last))
}

/// Keeps a title read after a cue. One that runs to the end of the fragment,
/// like "let us sing How Great", may go on with "Thou Art", so it can't queue
/// yet: it shows as a card and the cue waits for the rest.
pub(super) fn title_after_cue(
    title: String,
    after: &str,
    (capital, cued): (bool, bool),
    titles: &mut Vec<(String, bool)>,
    hold: &mut Option<PendingKind>,
    carry: &mut String,
) {
    if titles.iter().any(|(known, _)| *known == title) {
        return;
    }
    // "Amazing Grace sorry" with the fix in the next fragment: drop the marker.
    if let Some(head) = without_trailing_marker(&title) {
        titles.push((head.to_owned(), false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title {
                capital,
                cued: false,
            });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, on second thought": another title may follow, so no queue.
    if ends_on_switch(after) {
        titles.push((title, false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title {
                capital,
                cued: false,
            });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, sorry": the fix is coming, so this one can't queue.
    if after.contains([',', '.', '!', '?', ';']) && ends_on_correction(after) {
        titles.push((title, false));
        if hold.is_none() {
            *hold = Some(PendingKind::Title { capital, cued });
            carry.clear();
        }
        return;
    }
    // "Amazing Grace, um,": another title may follow, so it is a card for now.
    if let Some(hedged) = after
        .find(title.as_str())
        .and_then(|at| aside_after(&after[at + title.len()..]))
    {
        titles.push((title.clone(), false));
        if hold.is_none() {
            *hold = Some(PendingKind::Aside {
                capital,
                cued,
                hedged,
            });
            carry.clone_from(&title);
        }
        return;
    }
    // "Amazing Grace," waits like "Hymn 72," does: the next fragment may refuse it.
    let tail = after
        .find(title.as_str())
        .map_or("", |at| &after[at + title.len()..]);
    if hold.is_none() && (tail.trim_end().ends_with(',') || unfinished(&tokenize(tail))) {
        titles.push((title.clone(), false));
        *hold = Some(PendingKind::Comma { capital, cued });
        carry.clone_from(&title);
        return;
    }
    let cut = cut_short(after, &title);
    if (cut || runs_to_end(after, &title)) && hold.is_none() {
        *hold = Some(PendingKind::Title { capital, cued });
        carry.clone_from(&title);
        if !cut {
            titles.push((title, false));
        }
    } else {
        // "Amazing Grace, um, Blessed Assurance" may name either, so no queue.
        // A dash after it joins a second title the same way.
        let doubted = after.find(title.as_str()).is_some_and(|at| {
            let tail = &after[at + title.len()..];
            doubts_title(tail) || tail.trim_start().starts_with(['-', '–', '—'])
        });
        // A comma or a word of address inside it ("Amazing Grace, Ghana", "Amazing
        // Grace my friends Blessed Assurance") is a guess at where the title ends.
        let crossed = crosses_aside(after, &title);
        // "Amazing Grace, we won't sing it today" and "Amazing Grace, later" take it back.
        // Read only for a cued title, since an uncued one is a card either way.
        let refused = || {
            let from = after.find(title.as_str()).unwrap_or(0);
            title_refused(tail) || time_follows(&after[from..], title.split_whitespace().count())
        };
        let cued = cued && !doubted && !crossed && !refused();
        titles.push((title, cued));
    }
}

/// How much of the text after a cue is read for a title and what follows it. A
/// title is a few words, so the rest of a long fragment never changes the answer.
pub(super) fn title_window(after: &str) -> &str {
    const WINDOW: usize = 320;
    if after.len() <= WINDOW {
        return after;
    }
    let mut end = WINDOW;
    while !after.is_char_boundary(end) {
        end -= 1;
    }
    let lead = after.len() - after.trim_start().len();
    let cut = after[lead..end]
        .rfind(char::is_whitespace)
        .map_or(end, |at| lead + at);
    &after[..cut]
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
