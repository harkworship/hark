//! Words that bring in a reading ("turn with me to") and words that say it is no reading.

use crate::direct::parser::{self, Kind, Token};
use crate::direct::sentences::{ends_on_phrase, last_sentence};

/// "Verse" near these is part of a song, a poem or a document.
const SONG_TALK: &[&str] = &[
    "hymn",
    "hymns",
    "hymnal",
    "hymnals",
    "hymnbook",
    "hymnbooks",
    "song",
    "songs",
    "sing",
    "sang",
    "sung",
    "singing",
    "chorus",
    "stanza",
    "refrain",
    "poem",
    "report",
    "handbook",
    "choir",
    "musicians",
    "band",
    "organist",
    "pianist",
];

/// A song-talk word at `index`, or one of the phrases "worship team" and
/// "take it from" ("Choir, take it from verse two").
pub(super) fn song_talk(tokens: &[Token<'_>], index: usize) -> bool {
    song_word(tokens, index)
        || (tokens[index].is_word("take")
            && tokens.get(index + 1).is_some_and(|next| next.is_word("it"))
            && tokens.get(index + 2).is_some_and(|next| next.is_word("from")))
}

/// A word at `index` that only singing, a poem or a document brings up. "Take it from verse
/// two" alone may be said to a Bible reader too.
pub(crate) fn song_word(tokens: &[Token<'_>], index: usize) -> bool {
    let token = &tokens[index];
    let word_at = |offset: usize, word: &str| {
        tokens
            .get(index + offset)
            .is_some_and(|next| next.is_word(word))
    };
    // "Song of Solomon" and "Song of Songs" are books, not singing.
    let named = |at: usize| {
        tokens
            .get(at)
            .is_some_and(|name| name.is_any(&["solomon", "songs"]))
    };
    let song_book = token.is_any(&["song", "songs"]) && word_at(1, "of") && named(index + 2)
        || token.is_word("songs")
            && index >= 2
            && tokens[index - 1].is_word("of")
            && tokens[index - 2].is_any(&["song", "songs"]);
    (token.is_any(SONG_TALK) && !song_book) || (token.is_word("worship") && word_at(1, "team"))
}

/// "Let us stand" ends the reading, so a bare "verse 3" after it is no longer
/// the verse after the one read.
pub(super) const STAND_TALK: &[&str] = &["stand", "standing"];

/// "This verse" or "my favourite verse" talks about a verse, so it doesn't
/// wait for a number.
pub(super) const VERSE_DETERMINERS: &[&str] = &[
    "this",
    "that",
    "the",
    "a",
    "each",
    "every",
    "same",
    "last",
    "next",
    "which",
    "what",
    "my",
    "your",
    "our",
    "his",
    "her",
    "their",
    "favourite",
    "favorite",
    "whole",
    "one",
];

const STRONG_CUE_PHRASES: &[&str] = &[
    "please open your bibles to",
    "let us turn to",
    "let's turn to",
    "turn to",
    "open to",
    "turn with me to",
    "go to the book of",
    "the book of",
    "book of",
    "if you turn to",
    "if you'll turn to",
    "we will be reading from",
    "the bible says in",
    "turn in your bibles to",
    "turn in your bible to",
    "bibles to",
    "bible to",
    "read from",
    "reading from",
    "let's read",
    "our text is",
    "our scripture is",
    "reading is",
    "reading is from",
    "the lesson is from",
    // Not bare "taken from": "the joy was taken from Mark" is talk.
    "is taken from",
    "writes in",
    "wrote in",
    "go to",
    "go with me to",
    "flip to",
    "flip over to",
    "turn over to",
    "find",
    "let us read",
    "let us take",
    "let's take",
    "turn go",
    "we are reading",
    "we're reading",
    "says in",
    "said in",
    "according to",
    "gospel of",
    "chapter",
];

/// Words that say the next thing read out is scripture.
const READING_WORDS: &[&str] = &[
    "text",
    "reading",
    "read",
    "bible",
    "bibles",
    "scripture",
    "scriptures",
    "passage",
    "lesson",
    "turn",
    "open",
    "gospel",
];

/// The fragment ends on a cue like "turn with me to", so a book opening the
/// next one is called for. A bare "from" or "in" counts only in reading talk.
pub(super) fn ends_on_cue(text: &str, tokens: &[Token<'_>]) -> bool {
    let Some(last) = tokens
        .iter()
        .rev()
        .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
    else {
        return false;
    };
    let reading = || tokens.iter().any(|token| token.is_any(READING_WORDS));
    scripture_cue(text) || (last.is_any(&["from", "in", "to"]) && reading())
}

pub(super) fn scripture_cue(prefix: &str) -> bool {
    ends_on_phrase(prefix, STRONG_CUE_PHRASES)
}

/// Cues that quote a chapter rather than open it: "as David says in Psalm 23".
const CITING: &[&str] = &[
    "says in",
    "said in",
    "writes in",
    "wrote in",
    "according to",
];

/// "Let's read the whole of Psalm 91" asks for the chapter itself.
pub(super) const WHOLE_CHAPTER: &[&str] = &["the whole of", "all of"];

/// Words that ask the room to open or read what comes next, unlike "the gospel of" or "says in",
/// which only name it.
const READING_ORDERS: &[&str] = &[
    "turn to",
    "turn with me to",
    "open to",
    "bibles to",
    "bible to",
    "go to",
    "go with me to",
    "flip to",
    "flip over to",
    "turn over to",
    "find",
    "read",
    "read from",
    "reading from",
    "let's read",
    "let us read",
    "let us take",
    "let's take",
    "we are reading",
    "we're reading",
    "our text is",
    "our scripture is",
    "reading is from",
    "the lesson is from",
    "is taken from",
    "we will be reading from",
    "go to the book of",
    "turn go",
    "open",
    "open up",
    "open up to",
];

/// Whether the sentence before a chapter asks the room to read it: "Let's read", "Turn with
/// me to", or "Our reading this morning is from". A quote ("as David says in") never does.
pub(super) fn reading_order(before: &str) -> bool {
    if ends_on_phrase(before, CITING) {
        return false;
    }
    // "Open your Bibles to the book of James, chapter one" orders James as "to James" does.
    let low = before.to_ascii_lowercase();
    let before = [
        "the book of",
        "the letter of",
        "the epistle of",
        "the gospel of",
    ]
    .into_iter()
    .find(|named| ends_on_phrase(&low, &[named]))
    .and_then(|named| before.get(..low.rfind(named)?))
    .unwrap_or(before);
    let tokens = parser::tokenize(before);
    let last = tokens
        .iter()
        .rev()
        .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
    // "Our call to worship is Psalm 15" and "The gospel reading is Luke 15" name the reading.
    let announced = || {
        parser::tokenize(last_sentence(before))
            .iter()
            .any(|token| token.is_any(ANNOUNCED))
    };
    ends_on_phrase(before, READING_ORDERS)
        || last.is_some_and(|last| last.is_any(&["from", "in", "to"]))
            && (tokens.iter().any(|token| token.is_any(READING_WORDS)) || announced())
        || last.is_some_and(|last| last.is_word("is")) && announced()
}

/// Words that name the reading of a service: "the epistle", "our call to worship".
const ANNOUNCED: &[&str] = &[
    "text",
    "reading",
    "scripture",
    "passage",
    "lesson",
    "gospel",
    "epistle",
    "worship",
];
