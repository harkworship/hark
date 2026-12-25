//! Spoken requests for another Bible: "in the NIV", "let us read it in King James".
//!
//! Naming a Bible isn't asking for one. Preachers talk about Bibles, and many of the names are
//! ordinary English: "the message of the cross", "the French Revolution". So a name counts only
//! where the words around it ask for it, and the more ordinary the name, the more they must say.
//! This runs on every unfinished transcript, so it is one pass over the words.

use std::borrow::Cow;

use super::books::BOOKS;
use super::parser::{lowered, parse_spoken_number};

/// How sure a name is to mean a Bible, and so how much must be said around it.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// Said for nothing else: "NIV", "New Revised Standard". Asked for by "in the NIV", a verb
    /// ("give me the NIV"), a verse beside it, or having the sentence to itself.
    Clear,
    /// The start of other things too: "King James", "new living". Asked for in the same ways,
    /// but only once the next words show that the name is over.
    Short,
    /// Ordinary English: "message", "French". Also needs a verb that tells someone to show it,
    /// or a verse in front of "in the message".
    Word,
}
use Kind::{Clear, Short, Word};

/// Every name, and the abbreviation its Bible has in the database. The first match counts, so a
/// longer name comes before a shorter one with the same start. The words "version",
/// "translation" and "bible" after a name are read by [`mention_at`], so they aren't here.
const NAMES: &[(&[&str], &str, Kind)] = &[
    (&["niv"], "NIV", Clear),
    (&["new", "international"], "NIV", Short),
    (&["esv"], "ESV", Clear),
    (&["english", "standard"], "ESV", Short),
    (&["nasb"], "NASB", Clear),
    (&["new", "american", "standard"], "NASB", Clear),
    // Other Bibles, listed so they aren't taken for the NASB and the NET.
    (&["new", "american", "bible"], "NAB", Clear),
    (&["new", "english", "bible"], "NEB", Clear),
    (&["new", "american"], "NASB", Short),
    (&["nkjv"], "NKJV", Clear),
    (&["new", "king", "james"], "NKJV", Clear),
    (&["nlt"], "NLT", Clear),
    (&["new", "living"], "NLT", Short),
    (&["kjv"], "KJV", Clear),
    (&["king", "james"], "KJV", Short),
    (&["amplified"], "AMP", Short),
    (&["amp"], "AMP", Short),
    (&["asv"], "ASV", Clear),
    (&["american", "standard"], "ASV", Short),
    (&["bsb"], "BSB", Clear),
    (&["berean", "standard"], "BSB", Clear),
    (&["berean"], "BSB", Word),
    (&["ylt"], "YLT", Clear),
    (&["young's", "literal"], "YLT", Clear),
    (&["youngs", "literal"], "YLT", Clear),
    (&["msg"], "MSG", Short),
    (&["message"], "MSG", Word),
    (&["hcsb"], "HCSB", Clear),
    (&["holman", "christian", "standard"], "HCSB", Clear),
    (&["holman", "christian"], "HCSB", Clear),
    (&["csb"], "CSB", Clear),
    (&["christian", "standard"], "CSB", Short),
    (&["nrsv"], "NRSV", Clear),
    (&["new", "revised", "standard"], "NRSV", Clear),
    (&["rsv"], "RSV", Clear),
    (&["revised", "standard"], "RSV", Short),
    (&["net"], "NET", Word),
    (&["new", "english"], "NET", Word),
    (&["cev"], "CEV", Clear),
    (&["contemporary", "english"], "CEV", Word),
    (&["gnt"], "GNT", Clear),
    (&["gnb"], "GNT", Clear),
    (&["good", "news"], "GNT", Word),
    (&["sparv"], "SpaRV", Clear),
    (&["reina", "valera"], "SpaRV", Clear),
    (&["spanish"], "SpaRV", Word),
    (&["frejnd"], "FreJND", Clear),
    (&["darby", "french"], "FreJND", Clear),
    (&["french"], "FreJND", Word),
    (&["porblivre"], "PorBLivre", Clear),
    (&["biblia", "livre"], "PorBLivre", Clear),
    (&["portuguese"], "PorBLivre", Word),
    (&["elberfelder"], "GerElb1905", Clear),
    (&["german"], "GerElb1905", Word),
    (&["chinese", "union"], "ChiUn", Clear),
    (&["chinese"], "ChiUn", Word),
];

/// Said around a request without changing it: "okay, NIV, please".
const POLITE: &[&str] = &[
    "the", "please", "now", "again", "then", "so", "and", "okay", "ok", "alright", "right", "well",
    "yes", "no", "also", "just", "um", "uh", "actually", "sorry", "here", "today", "instead",
    "for", "me", "us", "this", "time", "quickly", "thank", "you", "i", "mean", "said",
];

/// Words that can follow a request for any name, however ordinary.
const AFTER: &[&str] = &["please", "now", "again", "instead", "quickly"];

/// Words that show a [`Short`] name is over: "in the Amplified it says".
const GOES_ON: &[&str] = &[
    "it", "it's", "says", "say", "said", "reads", "puts", "and", "we", "you", "i", "so", "that",
    "where", "because", "but", "he", "this", "there", "then", "or", "today", "tonight",
];

/// Ask to see something in a Bible: "read it in the message".
const SHOWS: &[&str] = &[
    "read", "reread", "reading", "give", "show", "put", "have", "get", "see", "hear", "look",
    "view", "display", "bring", "pull", "want", "like", "need", "check", "quote", "take", "try",
    "open", "listen",
];

/// Ask for the Bible itself: "use the NIV", "can I have the NIV".
const TAKES: &[&str] = &[
    "use", "using", "try", "have", "see", "open", "check", "want", "need", "read", "get", "hear",
    "take", "do", "put", "bring", "pull",
];

/// Stand between the asking and the name: "show me that verse in", "change the Bible to".
const OBJECTS: &[&str] = &[
    "it",
    "that",
    "this",
    "these",
    "those",
    "them",
    "same",
    "whole",
    "the",
    "verse",
    "verses",
    "chapter",
    "passage",
    "scripture",
    "text",
    "bible",
    "version",
    "translation",
    "screen",
    "slide",
    "one",
    "first",
    "second",
    "third",
    "again",
    "now",
    "please",
    "for",
    "me",
    "us",
    "you",
    "also",
    "just",
    "up",
    "at",
    "to",
    "back",
    "over",
    "of",
    "and",
    "through",
];

/// The start of a sentence that tells or asks someone to do things, so that a later "and read
/// it" does too. "He stood and read it" tells a story.
const COMMANDS: &[&str] = &[
    "turn", "open", "go", "look", "take", "let", "let's", "lets", "come", "get", "give", "show",
    "put", "read", "can", "could", "will", "would",
];

#[derive(Clone, Copy, PartialEq)]
enum Break {
    None,
    Comma,
    Sentence,
}

/// A word of the transcript in lower case, and what ends after it.
struct Said<'a> {
    word: Cow<'a, str>,
    breaks: Break,
}

/// A Bible's name in the transcript, with any "version", "translation" or "bible" after it.
struct Mention {
    abbrev: &'static str,
    kind: Kind,
    /// "Version", "translation" or "bible" was said with it.
    titled: bool,
    start: usize,
    end: usize,
    /// Its sentence has named another Bible and not asked for it, so this may be a list.
    listed: bool,
}

/// The Bible that finished words ask for ("read it in the NIV"), if any. The last request wins.
pub(crate) fn translation_command(text: &str) -> Option<String> {
    requested(text, true)
}

/// Like [`translation_command`], for words the provider may still add to. A name that the next
/// word could change ("give me the message" / "of the cross") waits for that word.
pub(crate) fn early_translation_command(text: &str) -> Option<String> {
    requested(text, false)
}

fn requested(text: &str, finished: bool) -> Option<String> {
    let low = lowered(text);
    let mut said = split(&low);
    // A provider guesses the punctuation at the end of unfinished words.
    said.last_mut()?.breaks = if finished {
        Break::Sentence
    } else {
        Break::None
    };
    let mut asked = None;
    let mut listed = false;
    let mut at = 0;
    while at < said.len() {
        let end = if let Some(mut name) = mention_at(&said, at) {
            name.listed = listed;
            if !refused(&said, name.start) {
                if asks_for(&said, &name) {
                    asked = Some(name.abbrev);
                } else {
                    listed = true;
                }
            }
            name.end
        } else {
            at + 1
        };
        listed &= said[at..end]
            .iter()
            .all(|word| word.breaks != Break::Sentence);
        at = end;
    }
    asked.map(|abbrev| {
        log::info!("[DET-DIRECT] Translation command detected: {abbrev}");
        abbrev.to_string()
    })
}

/// The words of `low` and where its clauses end. "n.i.v." and "n-i-v" are one word.
fn split(low: &str) -> Vec<Said<'_>> {
    // "King James'" keeps its apostrophe, so it isn't the name.
    let edge = |ch: char| !ch.is_alphanumeric() && ch != '\'';
    let mut said: Vec<Said<'_>> = Vec::with_capacity(low.len() / 4 + 1);
    for part in low.split_whitespace() {
        let word = part.trim_matches(edge);
        let tail = &part[part.trim_end_matches(edge).len()..];
        let mut breaks = if tail.contains(['.', '?', '!']) {
            Break::Sentence
        } else if tail.contains([',', ';', ':', '—', '…']) {
            Break::Comma
        } else {
            Break::None
        };
        let letters = word
            .split(['.', '-'])
            .all(|piece| piece.len() == 1 && !piece.starts_with(|ch: char| ch.is_ascii_digit()));
        // The full stop in "N.I.V. says" belongs to the letters.
        if letters && tail == "." {
            breaks = Break::None;
        }
        match said.last_mut() {
            Some(last) if word.is_empty() => {
                if breaks != Break::None {
                    last.breaks = breaks;
                }
            }
            _ => said.push(Said {
                word: if letters && word.len() > 1 {
                    Cow::Owned(word.replace(['.', '-'], ""))
                } else {
                    Cow::Borrowed(word)
                },
                breaks,
            }),
        }
    }
    said
}

/// The word at `at`, if nothing ends between it and the word before.
fn next<'a>(said: &'a [Said<'_>], at: usize) -> Option<&'a str> {
    let joined = at == 0 || said.get(at - 1)?.breaks == Break::None;
    said.get(at).filter(|_| joined).map(|said| &*said.word)
}

/// The word before `at`, if nothing ends between them.
fn before<'a>(said: &'a [Said<'_>], at: usize) -> Option<&'a str> {
    let word = said.get(at.checked_sub(1)?)?;
    (word.breaks == Break::None).then_some(&*word.word)
}

fn mention_at(said: &[Said<'_>], at: usize) -> Option<Mention> {
    let first = &*said[at].word;
    let named = NAMES.iter().find(|(words, ..)| {
        first == words[0] && (1..words.len()).all(|i| next(said, at + i) == Some(words[i]))
    });
    let (abbrev, mut kind, mut end) = match named {
        Some(&(words, abbrev, kind)) => (abbrev, kind, at + words.len()),
        None => spelled(said, at)?,
    };
    let mut titled = false;
    while let Some(word @ ("version" | "translation" | "bible")) = next(said, end) {
        titled = true;
        kind = match kind {
            Word => Short,
            // "New International Bible" may go on as "College".
            Short if word == "bible" => Short,
            _ => Clear,
        };
        end += 1;
        if (0..3).all(|i| next(said, end + i) == Some(["of", "the", "bible"][i])) {
            end += 3;
        }
    }
    Some(Mention {
        abbrev,
        kind,
        titled,
        start: at,
        end,
        listed: false,
    })
}

/// A name said letter by letter, however Whisper cuts it: "n i v", "N IV". An "a" is
/// joined only to single letters: "a MP" is a member of parliament, not the AMP.
fn spelled(said: &[Said<'_>], at: usize) -> Option<(&'static str, Kind, usize)> {
    if said[at].word.len() != 1 {
        return None;
    }
    let mut letters = String::new();
    for (i, piece) in said[at..].iter().enumerate() {
        letters.push_str(&piece.word);
        if letters.len() > 4 || (said[at].word == "a" && piece.word.len() > 1) {
            return None;
        }
        let name = NAMES.iter().find(|(words, ..)| **words == [&*letters]);
        if let Some((_, abbrev, _)) = name {
            return Some((abbrev, Clear, at + i + 1));
        }
    }
    None
}

/// Whether the words around a name ask for that Bible.
fn asks_for(said: &[Said<'_>], name: &Mention) -> bool {
    let ordinary = name.kind == Word;
    let verse_next = !ordinary && verse_after(said, name.end);
    if name.kind != Clear && !verse_next && !over(said, name) {
        return false;
    }
    let the = before(said, name.start) == Some("the");
    let start = name.start - usize::from(the);
    if alone(said, name, start) || verse_next || (!ordinary && verse_before(said, start)) {
        return true;
    }
    // "The Amplified Bible says it like this", "what does the NIV say".
    if let Some("says" | "say" | "reads" | "puts" | "put") = next(said, name.end) {
        let wondered = matches!(before(said, start), Some("what" | "how" | "does"));
        if name.titled || (!ordinary && wondered) {
            return true;
        }
    }
    let Some(word) = before(said, start) else {
        return false;
    };
    let at = start - 1;
    let this_is = |at| before(said, at) == Some("is") && before(said, at - 1) == Some("this");
    match word {
        "in" => {
            let sure = match name.kind {
                Clear => true,
                // "Joy in new living" has no "the".
                Short => the || matches!(next(said, name.end), Some("it" | "it's")),
                Word => false,
            };
            sure || asked_to_show(said, at, name) || verse_before(said, at)
        }
        "from" => {
            asked_to_show(said, at, name)
                || verse_before(said, at)
                || (!ordinary && (this_is(at) || before(said, at) == Some("taken")))
        }
        "to" => asked_to_change(said, at, ordinary),
        "is" => !ordinary && this_is(start),
        "me" | "us" => {
            matches!(before(said, at), Some("give" | "show" | "read" | "get"))
                && (!ordinary || (tells(said, at - 1) && name.abbrev != "GNT"))
        }
        // "Look at the NIV", "put up the NIV", "go with the NIV".
        "at" | "up" | "with" => {
            !ordinary
                && matches!(
                    before(said, at),
                    Some("look" | "put" | "bring" | "pull" | "go")
                )
                && tells(said, at - 1)
        }
        _ if ordinary => word == "use" && name.abbrev != "NET" && tells(said, at),
        _ => TAKES.contains(&word) && tells(said, at),
    }
}

/// Whether the words after a name that could go on as something else show that it is over.
fn over(said: &[Said<'_>], name: &Mention) -> bool {
    let word = |i: usize| next(said, name.end + i);
    match word(0) {
        None => said[name.end - 1].breaks != Break::None,
        Some("for") => matches!(word(1), Some("me" | "us")),
        Some("on") => word(1) == Some("screen") || word(2) == Some("screen"),
        // "The message version of verse five", and not "of this song".
        Some("of") => {
            let verse = |word| matches!(word, Some("verse" | "scripture" | "passage" | "text"));
            name.titled && (verse(word(1)) || verse(word(2)) || verse_after(said, name.end + 1))
        }
        Some(word) => AFTER.contains(&word) || (name.kind == Short && GOES_ON.contains(&word)),
    }
}

/// Whether the name has its sentence to itself: "NIV, please." An ordinary word needs its "in"
/// or a "please".
fn alone(said: &[Said<'_>], name: &Mention, start: usize) -> bool {
    let ends = |said: &Said<'_>| said.breaks == Break::Sentence;
    let polite = |said: &Said<'_>| POLITE.contains(&&*said.word);
    // What follows the name in its sentence, once it's sure where that ends.
    let rest = &said[name.end - 1..];
    let Some(last) = rest.iter().position(ends) else {
        return false;
    };
    let rest = &rest[1..=last];
    let please = rest.first().is_some_and(|said| said.word == "please");
    let inside = match before(said, start) {
        Some("in") => true,
        Some("from") => name.kind != Word,
        _ => false,
    };
    if name.kind == Word && !inside && !please {
        return false;
    }
    // "Next slide, NIV." But a list of Bibles asks for none of them.
    let clause = (name.kind == Clear || please) && !name.listed;
    rest.iter().all(polite)
        && said[..start - usize::from(inside)]
            .iter()
            .rev()
            .take_while(|said| !(ends(said) || (clause && said.breaks == Break::Comma)))
            .all(polite)
}

/// Whether the clause says no before `at`: "that's not in the NIV". "Why don't we" says yes.
fn refused(said: &[Said<'_>], at: usize) -> bool {
    let mut at = at;
    while let Some(word) = before(said, at) {
        at -= 1;
        let asking = matches!(next(said, at + 1), Some("we" | "you" | "i"));
        if matches!(word, "not" | "never" | "cannot" | "than" | "nor")
            || (word.ends_with("n't") && !asking)
        {
            return true;
        }
    }
    false
}

/// Whether the words before the "in" or "from" at `at` ask to see something: "read it",
/// "can I have that verse".
fn asked_to_show(said: &[Said<'_>], at: usize, name: &Mention) -> bool {
    let Some(verb) = verb_before(said, at, SHOWS) else {
        return false;
    };
    // "Put it in the net" is about fish.
    let fishing = name.kind == Word
        && name.abbrev == "NET"
        && matches!(&*said[verb].word, "put" | "get" | "take" | "bring" | "pull");
    !fishing && tells(said, verb)
}

/// Whether the words before the "to" at `at` ask for a change: "switch to", "change it to",
/// "go back to". "Go to the message he preached" isn't one, so an ordinary word needs "switch".
fn asked_to_change(said: &[Said<'_>], at: usize, ordinary: bool) -> bool {
    const CHANGES: &[&str] = &["switch", "change", "swap", "flip", "set"];
    const GOES: &[&str] = &[
        "go", "move", "turn", "come", "jump", "take", "bring", "return", "back", "over",
    ];
    if let Some(verb) = verb_before(said, at, CHANGES) {
        return !ordinary || tells(said, verb);
    }
    // "Switch from the NIV to the ESV."
    let from = |i: &usize| next(said, i + 1) == Some("from") && CHANGES.contains(&&*said[*i].word);
    !ordinary
        && (verb_before(said, at, GOES).is_some()
            || (0..at).rfind(from).is_some_and(|verb| tells(said, verb)))
}

/// The verb from `verbs` that the words before `at` belong to, past "it", "that verse" or a
/// reference.
fn verb_before(said: &[Said<'_>], at: usize, verbs: &[&str]) -> Option<usize> {
    let ended = |said: &Said<'_>| said.breaks == Break::Sentence;
    for (i, here) in said[..at].iter().enumerate().rev() {
        let word = &*here.word;
        if ended(here) {
            return None;
        }
        if verbs.contains(&word) {
            return Some(i);
        }
        if !OBJECTS.contains(&word) && !numeric(word) && !book(word) {
            return None;
        }
    }
    None
}

/// Whether the verb at `verb` tells or asks someone to do it: "read it", "let's read it", "can
/// you read it", "I want to read it". "He read it" doesn't.
fn tells(said: &[Said<'_>], verb: usize) -> bool {
    const SOFT: &[&str] = &[
        "just", "also", "now", "then", "please", "quickly", "again", "so", "okay", "ok", "well",
        "alright", "but", "or", "um", "uh",
    ];
    const MODALS: &[&str] = &[
        "can", "could", "may", "shall", "will", "would", "should", "might", "don't", "can't",
        "couldn't", "won't", "do",
    ];
    const WANTS: &[&str] = &[
        "want", "like", "love", "going", "need", "have", "wish", "trying", "try",
    ];
    let mut at = verb;
    while before(said, at).is_some_and(|word| SOFT.contains(&word)) {
        at -= 1;
    }
    let Some(word) = before(said, at) else {
        return true;
    };
    let earlier = before(said, at - 1).unwrap_or_default();
    let wants = matches!(&*said[verb].word, "want" | "need");
    match word {
        "let's" | "lets" | "we'll" | "i'll" | "gonna" | "wanna" | "i'm" | "we're" => true,
        "me" | "us" => earlier == "let",
        "we" | "i" => wants || MODALS.contains(&earlier),
        "you" => MODALS.contains(&earlier),
        "to" => WANTS.contains(&earlier),
        "be" => matches!(&*said[verb].word, "reading" | "using"),
        "i'd" | "we'd" | "would" => said[verb].word == "like",
        "will" | "am" | "are" => matches!(earlier, "i" | "we"),
        "can" | "could" => earlier == "you" && before(said, at - 2) == Some("if"),
        "and" => said[..at - 1]
            .iter()
            .rposition(|word| word.breaks == Break::Sentence)
            .map_or(&said[..at - 1], |end| &said[end + 1..at - 1])
            .iter()
            .find(|word| !POLITE.contains(&&*word.word))
            .is_some_and(|word| COMMANDS.contains(&&*word.word)),
        _ => false,
    }
}

/// Whether a verse or chapter ends right before `at`: "John 3:16, NIV", "verse five in French".
fn verse_before(said: &[Said<'_>], at: usize) -> bool {
    let mut number = false;
    for here in said[..at].iter().rev() {
        let word = &*here.word;
        if here.breaks == Break::Sentence {
            return false;
        }
        if numeric(word) {
            number = true;
        } else if !(number && matches!(word, "and" | "to" | "through")) {
            return number && (matches!(word, "verse" | "verses" | "chapter") || book(word));
        }
    }
    false
}

/// Whether a verse or chapter starts at `at`: "NIV, John 3:16", "NLT First Corinthians 13".
fn verse_after(said: &[Said<'_>], at: usize) -> bool {
    if said[at - 1].breaks == Break::Sentence {
        return false;
    }
    let word = |i: usize| said.get(at + i).map_or("", |said| &*said.word);
    let counted = matches!(word(0), "first" | "second" | "third") || numeric(word(0));
    let from = usize::from(counted && book(word(1)));
    (book(word(from)) || matches!(word(0), "verse" | "verses" | "chapter"))
        && (numeric(word(from + 1)) || matches!(word(from + 1), "chapter" | "verse"))
}

fn numeric(word: &str) -> bool {
    word.starts_with(|ch: char| ch.is_ascii_digit()) || parse_spoken_number(word).is_some()
}

/// Whether `word` is a book of the Bible, or the last word of one ("Corinthians").
fn book(word: &str) -> bool {
    BOOKS.iter().any(|book| {
        let last = book.name.rsplit(' ').next().unwrap_or(book.name);
        last.eq_ignore_ascii_case(word)
            || book
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(word))
    })
}

#[cfg(test)]
mod tests;
