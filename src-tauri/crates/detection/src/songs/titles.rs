//! Reads a song title out of the words after a cue.

use super::cue_scan::Named;
use super::cues::{names_no_song_part, SINGERS, SINGER_TITLES};
use super::pending::PendingKind;
use super::take_backs::ends_on_switch;
use super::title_ends::{
    aside_after, crosses_aside, doubts_title, without_trailing_marker,
};
use super::words::{snippet_window, word_char};
use super::{SongQuery, TitleCandidate};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::last_sentence;
use crate::direct::parser::{
    among as is_any, defers, ends_on_correction, parse_spoken_number, puts_off,
    tokenize, unfinished, Kind, PutOff, Token, ADDRESS_WORDS,
};

pub(super) const TITLE_MAX_WORDS: usize = 8;

pub(super) const PENDING_TITLE_MAX_WORDS: usize = 8;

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
        listed: false,
    })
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
    named: &mut Named,
) {
    if named.titles.iter().any(|(known, _)| *known == title) {
        return;
    }
    let unsure = PendingKind::Title {
        capital,
        cued: false,
    };
    // "Amazing Grace sorry" with the fix in the next fragment: drop the marker.
    if let Some(head) = without_trailing_marker(&title) {
        named.titles.push((head.to_owned(), false));
        named.wait_for(unsure, "");
        return;
    }
    // "Amazing Grace, on second thought": another title may follow, so no queue.
    if ends_on_switch(after) {
        named.titles.push((title, false));
        named.wait_for(unsure, "");
        return;
    }
    // "Amazing Grace, sorry": the fix is coming, so this one can't queue.
    if after.contains([',', '.', '!', '?', ';']) && ends_on_correction(after) {
        named.titles.push((title, false));
        named.wait_for(PendingKind::Title { capital, cued }, "");
        return;
    }
    let tail = after
        .find(title.as_str())
        .map(|at| &after[at + title.len()..]);
    // "Amazing Grace, um,": another title may follow, so it is a card for now.
    if let Some(hedged) = tail.and_then(aside_after) {
        let kind = PendingKind::Aside {
            capital,
            cued,
            hedged,
        };
        named.wait_for(kind, &title);
        named.titles.push((title, false));
        return;
    }
    if named.hold.is_none() {
        // "Amazing Grace," waits like "Hymn 72," does: the next fragment may refuse it.
        let rest = tail.unwrap_or_default();
        if rest.trim_end().ends_with(',') || unfinished(&tokenize(rest)) {
            named.wait_for(PendingKind::Comma { capital, cued }, &title);
            named.titles.push((title, false));
            return;
        }
        let cut = cut_short(after, &title);
        if cut || runs_to_end(after, &title) {
            named.wait_for(PendingKind::Title { capital, cued }, &title);
            if !cut {
                named.titles.push((title, false));
            }
            return;
        }
    }
    let cued = cued && is_sure(&title, after, tail);
    named.titles.push((title, cued));
}

/// Whether the words after a cue name `title` and nothing else. `tail` is what follows it.
fn is_sure(title: &str, after: &str, tail: Option<&str>) -> bool {
    // "Amazing Grace, um, Blessed Assurance" may name either, so no queue.
    // A dash after it joins a second title the same way.
    let doubted = tail
        .is_some_and(|tail| doubts_title(tail) || tail.trim_start().starts_with(['-', '–', '—']));
    // A comma or a word of address inside it ("Amazing Grace, Ghana", "Amazing
    // Grace my friends Blessed Assurance") is a guess at where the title ends.
    if doubted || crosses_aside(after, title) {
        return false;
    }
    // "Amazing Grace, we won't sing it today" and "Amazing Grace, later" take it back.
    let from = after.find(title).unwrap_or(0);
    !title_refused(tail.unwrap_or_default())
        && !time_follows(&after[from..], title.split_whitespace().count())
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
