//! The words that bring in a song ("let us sing", "our next hymn is") and whether they are a
//! call in the sentence they are said in.

use std::sync::OnceLock;

use aho_corasick::AhoCorasick;

use super::cueless::leads_in;
use super::hymn_word::HYMN_WORDS;
use super::numbers::hymn_value;
use super::read_title::TITLE_LEADING_FILLER;
use super::words::{last_words, names_a_book, sentence_tail, sentence_tail_keep_comma};
use crate::direct::parser::{among as is_any, parse_spoken_number, tokenize, Kind, Token};
use crate::direct::sentences::last_sentence;

#[derive(Clone, Copy)]
pub(super) enum Cue {
    Hymn,
    Homophone,
    Pm,
    /// "Song number 145" in a clause of its own.
    Song,
    Singing,
    /// A weaker way into a song, as in "we'll close with" or "let's go into".
    /// It takes a title only when Whisper wrote it with a capital. When
    /// `cued` is false the title goes to the app as uncued, so it shows as a
    /// card and never queues itself: "going into Egypt" is a sermon.
    Named {
        cued: bool,
    },
}

pub(super) const CUES: &[(&str, Cue)] = &[
    ("hymn", Cue::Hymn),
    ("hymnal", Cue::Hymn),
    ("hymnals", Cue::Hymn),
    ("hymnbook", Cue::Hymn),
    ("hymnbooks", Cue::Hymn),
    // Hymnals named with no hymn word in them. Which one it is goes to the app through
    // `SongSpotter::named_hymnal`.
    ("mhb", Cue::Hymn),
    ("sda", Cue::Hymn),
    ("pcg", Cue::Hymn),
    ("nch", Cue::Hymn),
    // "PCG Twi 12": the church's Twi book named before its number.
    ("pcg twi", Cue::Hymn),
    ("sda twi", Cue::Hymn),
    ("sankey", Cue::Hymn),
    ("sacred songs and solos", Cue::Hymn),
    ("golden bells", Cue::Hymn),
    ("mission praise", Cue::Hymn),
    ("ancient and modern", Cue::Hymn),
    ("hymnary", Cue::Hymn),
    ("him", Cue::Homophone),
    ("hem", Cue::Homophone),
    ("human", Cue::Homophone),
    // "sing hymns number 44" is "hymn" heard with an s, so it needs a call as "him" does.
    ("hymns", Cue::Homophone),
    ("pm", Cue::Pm),
    ("song", Cue::Song),
    ("let's sing", Cue::Singing),
    ("let’s sing", Cue::Singing),
    ("let us sing", Cue::Singing),
    ("we'll sing", Cue::Singing),
    ("we’ll sing", Cue::Singing),
    ("we will sing", Cue::Singing),
    ("join me in singing", Cue::Singing),
    ("join us in singing", Cue::Singing),
    ("sing with me", Cue::Singing),
    ("stand and sing", Cue::Singing),
    ("our opening hymn", Cue::Singing),
    ("our closing hymn", Cue::Singing),
    ("the opening hymn", Cue::Singing),
    ("the closing hymn", Cue::Singing),
    ("as we sing", Cue::Singing),
    ("and sing", Cue::Singing),
    ("now sing", Cue::Singing),
    ("choir will sing", Cue::Singing),
    ("going to sing", Cue::Singing),
    ("gonna sing", Cue::Singing),
    ("next song is", Cue::Singing),
    ("last song is", Cue::Singing),
    ("next hymn is", Cue::Singing),
    ("hymn of the day is", Cue::Singing),
    ("song of the day is", Cue::Singing),
    ("us to sing", Cue::Singing),
    ("now we sing", Cue::Singing),
    ("now we'll sing", Cue::Singing),
    ("now we’ll sing", Cue::Singing),
    ("worship with", Cue::Named { cued: false }),
    ("close with", Cue::Named { cued: true }),
    ("take us into", Cue::Named { cued: true }),
    ("lead us in", Cue::Named { cued: true }),
    ("let's all sing", Cue::Singing),
    ("let’s all sing", Cue::Singing),
    ("let us all sing", Cue::Singing),
    ("closing song is", Cue::Singing),
    ("opening song is", Cue::Singing),
    ("song this morning is", Cue::Singing),
    ("hymn this morning is", Cue::Singing),
    ("ancient and modern", Cue::Hymn),
    ("the song is", Cue::Named { cued: false }),
    ("the song is called", Cue::Named { cued: false }),
    ("the hymn is called", Cue::Named { cued: false }),
    ("go into", Cue::Named { cued: false }),
    ("going into", Cue::Named { cued: false }),
    ("next song", Cue::Named { cued: false }),
    // "The youth will sing Because He Lives" names who sings, so only after one of SINGERS.
    ("will sing", Cue::Named { cued: true }),
    ("lift our voices with", Cue::Named { cued: true }),
    ("lift up our voices with", Cue::Named { cued: true }),
    ("raise our voices with", Cue::Named { cued: true }),
    // "Choir, give us Leaning on the Everlasting Arms". Only with a singer before it.
    ("give us", Cue::Named { cued: true }),
    // Pidgin: "make we sing" is "let us sing", "we go sing" is "we will sing".
    ("make we sing", Cue::Singing),
    ("make we all sing", Cue::Singing),
    ("we go sing", Cue::Singing),
    // "The men's fellowship will render Onward, Christian Soldiers". Only with a singer before.
    ("will render", Cue::Named { cued: true }),
    ("to render", Cue::Named { cued: true }),
    ("now render", Cue::Named { cued: true }),
    ("will minister", Cue::Named { cued: true }),
    ("special number is", Cue::Named { cued: true }),
    ("special number will be", Cue::Named { cued: true }),
    ("special song is", Cue::Named { cued: true }),
    ("special song will be", Cue::Named { cued: true }),
    ("special item is", Cue::Named { cued: true }),
    // "Let us praise God with To God Be the Glory", where "open with Psalm 23" reads.
    ("praise god with", Cue::Named { cued: true }),
    ("praise the lord with", Cue::Named { cued: true }),
    ("praise him with", Cue::Named { cued: true }),
    ("worship god with", Cue::Named { cued: true }),
    ("worship the lord with", Cue::Named { cued: true }),
    ("open with", Cue::Named { cued: true }),
    ("start with", Cue::Named { cued: true }),
    ("begin with", Cue::Named { cued: true }),
    ("end with", Cue::Named { cued: true }),
];

/// Who can be asked to "give us" a song.
pub(super) const SINGERS: &[&str] = &[
    "choir",
    "youth",
    "singers",
    "team",
    "band",
    "group",
    "congregation",
    "children",
    "ladies",
    "men",
    "women",
    "brothers",
    "sisters",
    "quartet",
    "soloist",
    "fellowship",
    "guild",
    "ensemble",
    "duet",
    "trio",
    "chorale",
    "chorus",
];

/// Cues that only ever name a title, never a number.
pub(super) const TITLE_ONLY_CUES: &[&str] = &[
    "will render",
    "to render",
    "now render",
    "will minister",
    "special number is",
    "special number will be",
    "special song is",
    "special song will be",
    "special item is",
    "praise god with",
    "praise the lord with",
    "praise him with",
    "worship god with",
    "worship the lord with",
    "open with",
    "start with",
    "begin with",
    "end with",
];

/// Titles a person who leads a song goes by: "Brother Kwame will sing", "Mama Esi, give us".
pub(super) const SINGER_TITLES: &[&str] = &[
    "mama",
    "maame",
    "papa",
    "brother",
    "sister",
    "auntie",
    "aunty",
    "uncle",
    "pastor",
    "elder",
    "deacon",
    "deaconess",
    "mr",
    "mrs",
    "miss",
    "madam",
    "nana",
    "minister",
    "evangelist",
    "prophet",
    "prophetess",
    "bishop",
    "reverend",
    "rev",
    "dr",
    "mummy",
    "daddy",
    "guest",
    "leader",
    "family",
];

/// Capital words that are no person's name before "will sing": "She will sing", "God will".
pub(super) const NOT_NAMES: &[&str] = &[
    "i",
    "he",
    "she",
    "we",
    "they",
    "you",
    "it",
    "who",
    "everyone",
    "everybody",
    "someone",
    "nobody",
    "all",
    "god",
    "jesus",
    "lord",
    "christ",
    "father",
    "spirit",
    "heaven",
    "angels",
    "saints",
    "the",
    "this",
    "that",
    "then",
    "now",
    "today",
    "tomorrow",
    "so",
    "and",
    "but",
    "also",
    "next",
    "here",
    "there",
    "what",
    "which",
    "one",
    "church",
];

/// What a service has that isn't a song, so "let's open with Prayer" names none.
const SERVICE_PARTS: &[&str] = &[
    "prayer",
    "prayers",
    "announcements",
    "offering",
    "offertory",
    "testimony",
    "testimonies",
    "scripture",
    "scriptures",
    "reading",
    "readings",
    "communion",
    "welcome",
    "greetings",
    "benediction",
    "sermon",
    "word",
    "lord's",
    "bible",
    "devotion",
    "silence",
    "meditation",
];

/// Cue words read in one fragment. A spoken fragment has a handful, so this
/// only stops a pasted wall of text from costing more than a few milliseconds.
pub(super) const MAX_CUES: usize = 64;

/// "After the hymn 2 ushers" and "during the opening hymn" place a hymn in
/// time, so a number after it is a count.
const TIME_WORDS: &[&str] = &["after", "during", "before", "through", "throughout"];

pub(super) fn cue_matcher() -> &'static AhoCorasick {
    static MATCHER: OnceLock<AhoCorasick> = OnceLock::new();
    MATCHER.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(CUES.iter().map(|&(phrase, _)| phrase))
            .expect("fixed song cues fit the matcher")
    })
}

/// "Our last song is done, let us pray" names no song: after these two weak cues a title that
/// starts in lowercase is not cued. It is still looked up, uncued, since a transcript may write
/// "amazing grace" in lowercase, and talk like "done" rarely matches a song. `before` ends on
/// the cue.
pub(super) fn names_no_song(before: &str, title: &str) -> bool {
    let before = before.trim_end().as_bytes();
    let ends_on_cue = |cue: &str| {
        let from = before.len().checked_sub(cue.len());
        from.is_some_and(|from| before[from..].eq_ignore_ascii_case(cue.as_bytes()))
    };
    let weak = ends_on_cue("next song is") || ends_on_cue("last song is");
    weak && title.starts_with(char::is_lowercase)
}

pub(super) fn homophone_is_licensed(before: &str, after: &str, is_pm: bool) -> bool {
    let mut previous = last_words(before, 3);
    if !is_pm {
        // "Open your hymn books to him 54": the books say which "him" it is.
        let books = |word: &str| is_any(word, &["hymnal", "hymnals", "hymnbook", "hymnbooks"]);
        let mut near = last_words(sentence_tail(before), 5).peekable();
        while let Some(word) = near.next() {
            let hymn_book = is_any(word, &["book", "books"])
                && near
                    .peek()
                    .is_some_and(|hymn| hymn.eq_ignore_ascii_case("hymn"));
            if books(word) || hymn_book {
                return true;
            }
        }
        // "Him number 72" opens its sentence, where "give him number 5" or "belongs to him
        // number one" goes to a person.
        let numbered = after
            .split_whitespace()
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("number"));
        let opens = last_words(sentence_tail(before), 1)
            .next()
            .is_none_or(|word| is_any(word, &["open", "sing", "singing"]));
        if numbered && opens {
            return true;
        }
    }
    // "sing to him" is worship, not a hymn number.
    if !is_pm {
        let mut words = last_words(before, 2);
        if words
            .next()
            .is_some_and(|word| is_any(word, &["to", "unto"]))
            && words
                .next()
                .is_some_and(|word| is_any(word, &["sing", "singing"]))
        {
            return false;
        }
    }
    if is_pm
        && !previous
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("to"))
    {
        return false;
    }
    // "Turn with me to him 459": a few small words can stand between the turn and the "to".
    if !is_pm && turns_to(sentence_tail(before)) {
        return true;
    }
    // "Let us stand for him 225.": standing is a call too, but only with the number said
    // straight after and ending the sentence, as "stand for him one more time" and "rise
    // for him 1, 2, 3, rise!" are worship.
    let number_ends = || {
        let tokens = tokenize(after);
        hymn_value(&tokens, 0)
            .is_some_and(|(_, end)| tokens.get(end).is_none_or(|token| token.kind == Kind::Stop))
    };
    previous.any(|word| {
        is_any(word, &["open", "turn", "sing", "singing"])
            || is_any(word, &["stand", "rise"]) && !is_pm && number_ends()
    })
}

/// Hymnals named by their letters, which also name a church or a class.
pub(super) const SHORT_NAMES: &[&str] = &["mhb", "sda", "pcg", "nch"];

/// A hymnal's letters as a clause of their own: "MHB 432.", "MHB 527, let's stand.", "So, SDA
/// number 28." or "MHB." then the number. The letters open their clause and the number ends it.
pub(super) fn said_alone(before: &str, tail: &[Token]) -> bool {
    let lead = before.trim_end();
    let opens = lead.is_empty() || lead.ends_with(['.', '!', '?', ',', ':']);
    let ends = |end: usize| {
        tail.get(end)
            .is_none_or(|token| matches!(token.kind, Kind::Stop | Kind::Comma))
    };
    let at = usize::from(
        tail.first()
            .is_some_and(|token| token.is_any(&["number", "no"])),
    );
    opens && (ends(0) || hymn_value(tail, at).is_some_and(|(_, end)| ends(end)))
}

/// Whether `before` ends on the hymn it is about to name: "Our opening hymn is" or "the closing
/// song". "The hymn writer was" goes on about something else.
pub(super) fn names_a_hymn(before: &str) -> bool {
    let mut words = last_words(last_sentence(before), 5);
    let hymn = |word: &str| is_any(word, &["hymn", "song", "selection"]);
    words
        .next()
        .is_some_and(|last| hymn(last) || is_any(last, &["is", "be"]) && words.any(hymn))
}

/// Whether `before` ends in a turn or open to, as in "turn with me to" or "let us all turn to".
pub(super) fn turns_to(before: &str) -> bool {
    const BETWEEN: &[&str] = &[
        "with", "me", "us", "all", "please", "kindly", "now", "again", "together", "quickly",
    ];
    let mut words = last_words(before, 6);
    if !words
        .next()
        .is_some_and(|word| word.eq_ignore_ascii_case("to"))
    {
        return false;
    }
    words
        .find(|word| !is_any(word, BETWEEN))
        .is_some_and(|word| is_any(word, &["turn", "open", "go", "flip"]))
}

pub(super) fn cue_is_incomplete(text: &str) -> bool {
    text.trim_matches(|ch: char| ch.is_whitespace() || matches!(ch, '.' | ',' | ':' | '!' | '?'))
        .split_whitespace()
        .all(|word| is_any(word, TITLE_LEADING_FILLER))
}

/// Words between who sings and the cue: "Papa Kofi, please give us", "Brother Yaw is going to
/// give us".
const BEFORE_CUE_HELPERS: &[&str] = &[
    "please", "kindly", "now", "also", "is", "going", "to", "about", "gonna", "will", "shall",
];

/// Whether the clause before a cue ends on who sings: a singer word ("the youth"), a title
/// ("Brother", "Sister,") or a name ("Brother Kwame", "Mama Esi,"), past any helper words.
pub(super) fn names_singer(before: &str) -> bool {
    let clause = sentence_tail_keep_comma(before);
    let last = clause
        .split_whitespace()
        .rev()
        .map(|word| word.trim_end_matches(','))
        .find(|word| !word.is_empty() && !is_any(word, BEFORE_CUE_HELPERS));
    let Some(last) = last else {
        return false;
    };
    let name = last.starts_with(char::is_uppercase)
        && last.chars().all(char::is_alphabetic)
        && !is_any(last, NOT_NAMES);
    is_any(last, SINGERS) || is_any(last, SINGER_TITLES) || name
}

/// Whether a singer is named in the clause before "to render": "the youth choir is going to".
pub(super) fn singer_in_clause(before: &str) -> bool {
    last_words(sentence_tail(before), 6)
        .any(|word| is_any(word, SINGERS) || is_any(word, SINGER_TITLES))
}

/// "Give us Blessed Assurance." opening its sentence asks for a song, where "Give us Thy
/// peace" and "give us this day" pray.
pub(super) fn opens_call(before: &str, after: &str) -> bool {
    let first = after.split_whitespace().next().unwrap_or("");
    sentence_tail_keep_comma(before).trim().is_empty()
        && first.starts_with(char::is_uppercase)
        && !is_any(
            first.trim_end_matches([',', '.']),
            &["thy", "thine", "your", "our", "this", "that", "us", "me"],
        )
}

/// Whether "give us" asks for time: "Five minutes", "a moment", "One Second".
pub(super) fn gives_time(after: &str) -> bool {
    const SPANS: &[&str] = &[
        "minute", "minutes", "second", "seconds", "moment", "moments", "hour", "hours", "break",
        "chance",
    ];
    after
        .split_whitespace()
        .take(3)
        .any(|word| is_any(word.trim_end_matches([',', '.']), SPANS))
}

/// Whether what follows "open with" or "praise God with" is a part of the service, a Bible
/// passage or a person, not a song: "Let's open with Prayer", "start with Psalm 23".
pub(super) fn names_no_song_part(after: &str) -> bool {
    let rest = after.trim_start().trim_start_matches(['"', '“', '‘']);
    let rest = ["the ", "The ", "our ", "Our ", "a ", "A "]
        .iter()
        .find_map(|lead| rest.strip_prefix(lead))
        .unwrap_or(rest);
    let first = rest
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '\''))
        .next()
        .unwrap_or("");
    names_a_book(rest) || is_any(first, SERVICE_PARTS) || is_any(first, SINGER_TITLES)
}

/// "Him 300." said on its own is "hymn 300": it opens its sentence and the number ends it,
/// where "give him 300" and "Him 3 times" don't. A call to the room may follow a comma, as in
/// "Him 17, all stand.", and the number may be said again, as in "Him 108 108."
pub(super) fn him_alone(before: &str, from: &str) -> bool {
    let said = from.get(3..).unwrap_or_default().trim();
    let number = match said.split_once(',') {
        Some((number, rest)) if leads_in(rest) => number.trim(),
        _ => said.trim_end_matches(['.', '!']),
    };
    from.starts_with('H')
        && sentence_tail_keep_comma(before).trim().is_empty()
        && (same_number(number).is_some_and(|n| (1..=999).contains(&n))
            || parse_spoken_number(number).is_some())
}

/// The one number `said` holds, said once or more: "108", "108 108", "108, 108."
fn same_number(said: &str) -> Option<i32> {
    let mut numbers = said
        .split(|ch: char| ch.is_whitespace() || matches!(ch, '.' | ','))
        .filter(|part| !part.is_empty())
        .map(|part| part.parse().ok());
    let first = numbers.next()??;
    numbers.all(|number| number == Some(first)).then_some(first)
}

/// Whether "after the hymn" or "during the opening hymn" ends `before`.
pub(super) fn follows_time_word(before: &str) -> bool {
    last_words(before, 4)
        .find(|word| !is_any(word, HYMN_WORDS))
        .is_some_and(|word| is_any(word, TIME_WORDS))
}
