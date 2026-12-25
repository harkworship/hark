//! Tells a song that is called for from one only spoken of while a passage is open.

use super::stems::content_stems;
use super::ReadingMode;
use crate::direct::detector::song_word;
use crate::direct::parser::{among, past, tokenize, Kind, Token};

/// Words that make a sentence with a song in it a call, whatever else it tells.
const CALLS: &[&str] = &[
    "let", "lets", "let's", "let\u{2019}s", "we'll", "we\u{2019}ll", "will", "shall", "please", "us", "now",
    "next", "verse", "verses", "chose", "chosen", "picked", "selected",
];

impl ReadingMode {
    /// Whether `text` calls for a song ("Let us sing hymn 245"), which ends the reading. "My
    /// father played in a band" is the sermon. A word the chapter has itself, such as the "new
    /// song" of Psalm 96, is still the reading.
    pub(super) fn calls_for_song(&self, text: &str) -> bool {
        let tokens = tokenize(text);
        let ours = |word: &str| content_stems(word).all(|stem| self.vocab.contains_key(&stem));
        let called = (0..tokens.len()).any(|at| {
            song_word(&tokens, at)
                && matches!(tokens[at].kind, Kind::Word(word) if !ours(word))
                && !in_passing(&tokens, at)
        });
        called && {
            let (_, words, unknown) = self.word_ids(text);
            unknown * 2 >= words
        }
    }
}

/// Whether the song word at `at` is part of a story or a remark: "my mother loved that hymn",
/// "the report from my doctor". Anything in doubt is a call, since "verse two" said after it
/// must not bring up the passage.
fn in_passing(tokens: &[Token<'_>], at: usize) -> bool {
    let stop = |token: &Token<'_>| token.kind == Kind::Stop;
    let pause = |token: &Token<'_>| matches!(token.kind, Kind::Stop | Kind::Comma);
    let start = tokens[..at].iter().rposition(stop).map_or(0, |stop| stop + 1);
    let after = tokens[at + 1..].split(stop).next().unwrap_or_default();
    let clause = tokens[..at].rsplit(pause).next().unwrap_or_default();
    let word = &tokens[at];

    // Nobody sings a report. "The poem, verse two" still has a verse of its own.
    if word.is_any(&["report", "handbook", "poem"]) {
        let next = after.iter().find(|token| !pause(token));
        return !next.is_some_and(|next| next.is_any(&["verse", "verses"]));
    }
    // "The choir sang that song for us just now" tells what they did.
    let (mut sung, mut just) = (false, false);
    let calls = tokens[start..=at].iter().chain(after).any(|token| {
        let telling = sung && (token.is_word("us") || just && token.is_word("now"));
        sung |= token.is_any(&["sang", "sung", "played", "led", "blessed"]);
        just = token.is_word("just");
        token.is_any(CALLS) && !telling
    });
    if calls {
        return false;
    }
    if word.is_any(&["choir", "band", "musicians", "organist", "pianist"]) {
        // "Choir, are you ready?" speaks to them, and "my son is in the choir" doesn't.
        return !clause.iter().all(|token| token.is_any(&["and", "so", "okay", "dear"]))
            || after.first().is_some_and(told);
    }
    // "As the hymn writer says" quotes a line.
    let blessed = matches!(after, [has, verb, ..]
        if has.is_any(&["has", "have"]) && (told(verb) || verb.is_word("blessed")));
    blessed
        || clause.iter().chain([word]).chain(after.first()).any(told)
        || after.first().is_some_and(|next| next.is_any(&["writer", "writers"]))
}

/// A verb that tells what happened: "sang", "loved", "used to".
fn told(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word) if past(&word.to_lowercase())
        || among(word, &["sung", "used", "had", "got", "knew", "heard", "taught", "grew", "began"]))
}
