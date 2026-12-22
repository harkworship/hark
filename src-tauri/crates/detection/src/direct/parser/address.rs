//! Reads the chapter and verse that follow a book: "chapter 3 verse 16", "3:16", "3 16".

use super::corrections::corrected;
use super::not_verses::{quantity_word, time_talk, NOT_PLURALS};
use super::numbers::{consume_number_at, grouped_hundreds};
use super::ranges::{explicit_verse_number, soft_run, soft_word, verse_range};
use super::room::{address_len, ADDRESS_WORDS};
use super::tokens::TokenSlice;
use super::tokens::{among, pause, Kind, Token};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Address {
    Book,
    Chapter {
        number: i32,
        awaiting_verse: bool,
        at_end: bool,
        /// A comma or full stop came straight after the number: "Ezekiel 37, the valley".
        paused: bool,
        /// How plainly the words after the number talk about the chapter.
        talk: Talk,
    },
    Verse {
        chapter: Option<i32>,
        first: i32,
        end: Option<i32>,
        also: Also,
    },
}

impl Address {
    /// One verse of a chapter, with no range and no list after it.
    pub(crate) fn one_verse(chapter: i32, first: i32) -> Self {
        Self::Verse {
            chapter: Some(chapter),
            first,
            end: None,
            also: Also::NONE,
        }
    }
}

/// How plainly the words after a chapter number talk about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Talk {
    /// Nothing says so, or they count something: "Ruth 2 cars are blocking".
    No,
    /// They could be about a person too: "John 3 about the parking", "Mark 3 Sarah wants".
    Loose,
    /// A verb and its object: "Job 38 is where God answers", "Acts 2 shows us".
    Clear,
}

/// The verses named after the first, in the order said: "verses 3, 5 and 9" or "3:23 and
/// 6:23". A chapter of `None` is the first verse's chapter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Also {
    verses: [(Option<i32>, i32); 4],
    len: u8,
}

impl Also {
    pub(crate) const NONE: Self = Self {
        verses: [(None, 0); 4],
        len: 0,
    };

    pub(crate) fn push(&mut self, chapter: Option<i32>, verse: i32) -> bool {
        let Some(slot) = self.verses.get_mut(usize::from(self.len)) else {
            return false;
        };
        *slot = (chapter, verse);
        self.len += 1;
        true
    }

    pub(crate) fn is_empty(self) -> bool {
        self.len == 0
    }

    pub(crate) fn len(self) -> usize {
        usize::from(self.len)
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (Option<i32>, i32)> + '_ {
        self.verses[..usize::from(self.len)].iter().copied()
    }

    pub(crate) fn contains(self, chapter: Option<i32>, verse: i32) -> bool {
        self.iter().any(|(said, listed)| {
            listed == verse && (said.is_none() || chapter.is_none() || said == chapter)
        })
    }
}

pub(crate) fn chapter_word(token: &Token<'_>) -> bool {
    token.is_word("chapter")
}

pub(crate) fn verse_word(token: &Token<'_>) -> bool {
    token.is_any(&["verse", "verses"])
}

pub(super) fn verse_separator(token: &Token<'_>) -> bool {
    verse_word(token) || token.is_any(&["versus", "v", "vs"])
}

/// Words that can sit between a chapter and "verse": "Romans 8, and from
/// verse 28". Anything else, as in "Psalm 23 we sang verse 3", is talk.
fn leads_to_verse(token: &Token<'_>) -> bool {
    token.kind == Kind::Comma
        || token.is_any(&[
            "and",
            "at",
            "from",
            "in",
            "the",
            "then",
            "beginning",
            "starting",
            "reading",
            "read",
            "look",
            "looking",
            "i'm",
            "i’m",
            "i",
            "am",
            "we",
            "we're",
            "we’re",
            "we'll",
            "we’ll",
            "will",
            "are",
            "uh",
            "um",
            "er",
            "ah",
            "start",
            "begin",
            "let's",
            "let’s",
            "let",
            "us",
            "shall",
        ])
}

/// How many tokens after a chapter lead to the word "verse": the words of `leads_to_verse`
/// and a word of address between, as in "Psalm 23, church, verse 4".
fn lead_len(rest: &[Token<'_>]) -> usize {
    let mut at = 0;
    while at < 8 {
        let Some(token) = rest.get(at) else { break };
        let step = if leads_to_verse(token) {
            1
        } else {
            address_len(rest, at)
        };
        if step == 0 {
            break;
        }
        at += step;
    }
    at
}

pub(super) fn ignore_intro(token: &Token<'_>) -> bool {
    matches!(
        token.kind,
        Kind::Comma | Kind::Stop | Kind::Dash | Kind::Other
    ) || token.is_any(&["uh", "um", "er", "ah"])
}

fn chapter_number(tokens: &[Token<'_>], start: usize, grouped: bool) -> Option<(i32, usize)> {
    if grouped {
        if let Some((number, end)) = grouped_hundreds(tokens, start) {
            // "one nineteen, verse one oh five": a comma may come before the "verse".
            let next = end + usize::from(tokens.get(end).is_some_and(|t| t.kind == Kind::Comma));
            if number <= 150
                && (end == tokens.len() || tokens.get(next).is_some_and(verse_separator))
            {
                return Some((number, end));
            }
        }
    }
    consume_number_at(tokens, start)
}

pub(super) fn address(tokens: &[Token<'_>], grouped: bool) -> Option<(Address, usize)> {
    let first = tokens.first()?;
    if verse_word(first) {
        let (verse, after) = explicit_verse_number(tokens, 1)?;
        let pending_chapter = tokens
            .get(after)
            .filter(|next| chapter_word(next))
            .and_then(|_| chapter_number(tokens, after + 1, grouped));
        let (chapter, after) =
            pending_chapter.map_or((None, after), |(number, end)| (Some(number), end));
        return Some((verse_range(tokens, verse, after, chapter), after));
    }

    let explicit = chapter_word(first);
    let (chapter, after_chapter) = chapter_number(tokens, usize::from(explicit), grouped)?;
    let rest = &tokens[after_chapter..];
    let lead = lead_len(rest);
    let verse_marker = rest.get(lead).is_some_and(verse_separator).then_some(lead);
    let colon = rest
        .first()
        .is_some_and(|token| token.kind == Kind::Colon || token.is_word("colon"));
    if colon || verse_marker.is_some() {
        let after_marker = after_chapter + if colon { 1 } else { verse_marker? + 1 };
        let skip = tokens[after_marker..]
            .iter()
            .take_while(|token| ignore_intro(token))
            .count();
        if let Some((verse, after_verse)) = explicit_verse_number(tokens, after_marker + skip) {
            // "Mark 6:30 on Wednesday" is a time.
            let time = verse % 15 == 0 && time_talk(tokens, after_verse);
            if colon && (time || tokens.get(after_verse).is_some_and(quantity_word)) {
                return None;
            }
            return Some((
                verse_range(tokens, verse, after_verse, Some(chapter)),
                after_verse,
            ));
        }
        return (after_marker + skip == tokens.len()).then_some((
            Address::Chapter {
                number: chapter,
                awaiting_verse: true,
                at_end: true,
                paused: true,
                talk: Talk::No,
            },
            after_marker,
        ));
    }
    if !explicit {
        // "Ephesians six, ten to eighteen" puts a comma where a colon goes.
        let comma = tokens
            .get(after_chapter)
            .is_some_and(|token| token.kind == Kind::Comma);
        let verse_at = after_chapter + usize::from(comma);
        let spoken_digits = tokens
            .get(verse_at + 1)
            .is_some_and(|token| token.is_word("oh"));
        let verse = if spoken_digits {
            grouped_hundreds(tokens, verse_at)
        } else {
            consume_number_at(tokens, verse_at)
        };
        if let Some((verse, after_verse)) = verse {
            // "Job 3 11 men", "Acts 2 4 of them" and "Mark 3 4 5" are
            // counting, not a verse.
            // "Mark 10 30 on Sunday" is a time, like the colon form.
            if tokens.get(after_verse).is_some_and(|token| {
                quantity_word(token) || token.is_word("of") || token.is_number()
            }) || (verse % 15 == 0 && time_talk(tokens, after_verse))
            {
                return None;
            }
            let address = verse_range(tokens, verse, after_verse, Some(chapter));
            // After a comma the number has to look like a verse: "Psalm 23,
            // one of my favourites" is still Psalm 23.
            // "Jeremiah 29, 11 for us" and "Romans 10, 9 please" close the same way.
            let verse_like = matches!(address, Address::Verse { end: Some(_), .. })
                || !tokens
                    .get(after_verse)
                    .is_some_and(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
                || tokens[after_verse..]
                    .iter()
                    .enumerate()
                    .all(|(at, token)| closing_word(token) || at == 0 && token.is_word("for"))
                // "Acts 17, 11 describes the Bereans": a verb opens the sentence about the verse.
                || matches!(tokens.get(after_verse).map(|token| token.kind),
                    Some(Kind::Word(word)) if NOT_PLURALS.contains(&word) || among(word, &["is", "was", "has"]));
            if !comma || verse_like {
                return Some((address, after_verse));
            }
        }
    }
    if rest.first().is_some_and(quantity_word) {
        return None;
    }
    // "Psalm 91 together" and "Jonah chapter two this morning" end the
    // reference as surely as a full stop does.
    let at_end = rest.iter().all(closing_word);
    Some((
        Address::Chapter {
            number: chapter,
            awaiting_verse: false,
            at_end,
            paused: rest
                .first()
                .is_some_and(|token| matches!(token.kind, Kind::Comma | Kind::Stop)),
            talk: chapter_talk(rest),
        },
        after_chapter,
    ))
}

/// Words after a chapter number that talk about the chapter rather than count something:
/// "Job 38 is where God answers", "Acts 2 shows us", "Matthew 6 we go read" and "Revelation
/// 21, a new heaven" plainly. Any other clause is loose talk: "Romans 9 wrestles with", "John
/// 17 Jesus prays". A count, a time or a range is not talk: "Ruth 2 cars", "Mark 10 out of 10"
/// is loose, and the caller asks more of a book that is also a name or a word.
fn chapter_talk(rest: &[Token<'_>]) -> Talk {
    let word = |at: usize| match rest.get(at).map(|token| token.kind) {
        Some(Kind::Word(word)) => Some(word),
        _ => None,
    };
    // A verb, then what it does to the chapter: "is where", "tells us", "has the".
    let verb = |word: &str| {
        among(word, &["is", "was", "has", "had"])
            || NOT_PLURALS
                .iter()
                .any(|verb| word.eq_ignore_ascii_case(verb))
            || word.len() > 3 && word.ends_with('s') && !word.ends_with("ss")
    };
    let object = |word: &str| {
        among(
            word,
            &[
                "the", "a", "an", "us", "me", "him", "her", "them", "you", "how", "what", "where",
                "why", "when", "that", "about", "all", "one", "my", "our", "his", "called",
            ],
        )
    };
    // "Luke 15 has three lost things", but not "has 3 kids".
    let things = |at: usize| {
        consume_number_at(rest, at).is_some_and(|(_, after)| {
            !rest
                .get(after)
                .is_some_and(|next| quantity_word(next) || next.is_word("of"))
        })
    };
    // "Revelation 21, a new heaven": a comma, then what the chapter is.
    if rest.first().is_some_and(|token| token.kind == Kind::Comma) {
        let phrase = word(1).is_some_and(|det| among(det, &["a", "an", "the", "all", "my", "our"]));
        return if phrase { Talk::Clear } else { Talk::No };
    }
    let Some(first) = word(0) else {
        return Talk::No;
    };
    // A known verb may go on with "with", and one that tells with "of": "Job 1 opens with a
    // scene", "Acts 9 tells of Saul". "Ruth 2 cars with" and "Mark 4 is of no use" can't.
    let tells = NOT_PLURALS
        .iter()
        .any(|verb| first.eq_ignore_ascii_case(verb));
    let known = tells || among(first, &["is", "was", "has", "had"]);
    // "we go read", "we see": someone reading the chapter, where "Mark 2 we said" is not.
    let reading = |at: usize| {
        word(at).is_some_and(|word| {
            among(
                word,
                &[
                    "read", "see", "learn", "find", "hear", "study", "look", "meet",
                ],
            )
        })
    };
    // "we go read", "we will see", "we dey read" (Ghana).
    let going = word(1).is_some_and(|go| among(go, &["go", "will", "can", "shall", "dey"]));
    let reader = among(first, &["we", "you", "i", "he", "she", "they"]);
    if verb(first) && (word(1).is_some_and(object) || known && things(1))
        || known && word(1).is_some_and(|next| next.eq_ignore_ascii_case("with"))
        || tells && word(1).is_some_and(|next| next.eq_ignore_ascii_case("of"))
        || reader && (reading(1) || going && reading(2))
    {
        return Talk::Clear;
    }
    // Any other clause that opens on a verb or a joining word: "Romans 9 wrestles with",
    // "Genesis 1 opened", "Psalm 51 after Nathan came", "John 17 Jesus prays". A noun
    // ("Genesis 2 hall is booked"), a count, a time or another number is not talk.
    let clause = verb(first)
        || first.len() > 4 && first.ends_with("ed")
        || among(
            first,
            &[
                "about", "where", "which", "after", "before", "to", "as", "when", "while", "in",
                "for", "because", "during", "from", "at", "by", "with", "through", "into", "can",
                "will", "should", "must", "may", "might", "we", "you", "they", "he", "she", "it",
            ],
        )
        || first.starts_with(char::is_uppercase)
            && first != "I"
            && word(1).is_some_and(|next| next.starts_with(char::is_lowercase) && verb(next));
    let counts =
        quantity_word(&rest[0]) || time_talk(rest, 0) || rest.get(1).is_some_and(Token::is_number);
    if clause && !counts {
        Talk::Loose
    } else {
        Talk::No
    }
}

/// Words that may close a reference as a full stop would: "together", "with me", "please".
fn closing_word(token: &Token<'_>) -> bool {
    ignore_intro(token)
        || token.is_any(ADDRESS_WORDS)
        || token.is_any(&[
            "together",
            "please",
            "today",
            "tonight",
            "now",
            "right",
            "this",
            "morning",
            "evening",
            "afternoon",
            "with",
            "me",
            "us",
            "everyone",
            "everybody",
        ])
}

pub(crate) fn parse_address(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    address(tokens, grouped).map(|(parsed, _)| parsed)
}

pub(crate) fn parse_book_tail(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    parse_book_tail_doubt(tokens, grouped, false).map(|(parsed, _)| parsed)
}

/// [`parse_book_tail`], and whether a fix after the address could not be trusted.
pub(crate) fn parse_book_tail_doubt(
    tokens: &[Token<'_>],
    grouped: bool,
    last: bool,
) -> Option<(Address, bool)> {
    let mut tail = tokens.trim_start_matches(ignore_intro);
    if tail.is_empty() || (tail.len() == 1 && chapter_word(&tail[0])) {
        return Some((Address::Book, false));
    }
    if tail
        .first()
        .is_some_and(|token| token.is_any(&["let's", "let’s"]))
    {
        if let Some(index) = tail.iter().take(5).position(chapter_word) {
            tail = &tail[index..];
        }
    }
    parse_tail_doubt(tail, (grouped, last))
}

pub(crate) fn parse_tail(tokens: &[Token<'_>], grouped: bool) -> Option<Address> {
    parse_tail_doubt(tokens, (grouped, false)).map(|(parsed, _)| parsed)
}

/// [`parse_tail`], and whether a fix after the address could not be trusted.
fn parse_tail_doubt(
    tokens: &[Token<'_>],
    (grouped, last): (bool, bool),
) -> Option<(Address, bool)> {
    let (parsed, after) = address(tokens, grouped)?;
    let (parsed, doubt) = corrected(tokens, parsed, after, (grouped, last));
    Some((parsed, doubt || counts_chapters(tokens)))
}

/// "Matthew 5, 6 and 7 is the sermon on the mount" may count three chapters in a row, so the
/// verses read from it are only a guess. "Matthew 5, 6 to 7" and "Matthew 5, 8 and 9" are verses.
fn counts_chapters(tokens: &[Token<'_>]) -> bool {
    let next = |from: usize| {
        let joined = |token: &&Token<'_>| token.kind == Kind::Comma || token.is_word("and");
        let gap = tokens
            .get(from..)
            .map_or(0, |rest| rest.iter().take_while(joined).count());
        consume_number_at(tokens, from + gap).filter(|_| gap > 0)
    };
    consume_number_at(tokens, 0).is_some_and(|(first, end)| {
        tokens
            .get(end)
            .is_some_and(|token| token.kind == Kind::Comma)
            && next(end).is_some_and(|(second, end)| {
                second == first + 1 && next(end).is_some_and(|(third, _)| third == second + 1)
            })
    })
}

/// "Romans 8:28, um, verse 38": the verse said after a pause or a filler with no "and", for
/// the same chapter. Nothing may follow it but pauses, fillers and address words.
pub(crate) fn verse_after_pause(tail: &[Token<'_>], grouped: bool) -> Option<i32> {
    let (Address::Verse { first, end, .. }, after) = address(tail, grouped)? else {
        return None;
    };
    let rest = &tail[after..];
    let (run, _) = soft_run(rest, 0);
    let rest = &rest[run..];
    let (verse, next) = rest
        .first()
        .filter(|token| verse_word(token))
        .and_then(|_| explicit_verse_number(rest, 1))?;
    let ends = rest[next..]
        .iter()
        .all(|token| pause(token) || soft_word(token));
    (run > 0 && ends && !(first..=end.unwrap_or(first)).contains(&verse)).then_some(verse)
}
