//! Reads the verses an address names past the first: "16 to 18", "3, 5 and 9", "then 13:4".

use super::address::{chapter_word, verse_separator, verse_word, Address, Also};
use super::not_verses::{clock_like, quantity_word, time_talk};
use super::numbers::{consume_number_at, grouped_hundreds};
use super::room::{address_len, ADDRESS_WORDS};
use super::tokens::{among, is_filler, Kind, Token};

pub(super) fn explicit_verse_number(tokens: &[Token<'_>], start: usize) -> Option<(i32, usize)> {
    grouped_hundreds(tokens, start).or_else(|| consume_number_at(tokens, start))
}

/// A filler or a word of address, which a speaker may drop between two verses.
pub(super) fn soft_word(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Word(word)
        if is_filler(word) || among(word, ADDRESS_WORDS) || among(word, &["ehm", "beloved"]))
}

/// How many tokens from `at` are commas, fillers and words of address (up to three words), and
/// how many of them are words.
pub(super) fn soft_run(tokens: &[Token<'_>], at: usize) -> (usize, usize) {
    let (mut len, mut words) = (0, 0);
    while let Some(token) = tokens.get(at + len) {
        if token.kind == Kind::Comma {
            len += 1;
            continue;
        }
        let step = if matches!(token.kind, Kind::Word(word)
            if is_filler(word) || among(word, &["ehm", "beloved"]))
        {
            1
        } else {
            address_len(tokens, at + len)
        };
        if step == 0 || words == 3 {
            break;
        }
        words += 1;
        len += step;
    }
    (len, words)
}

/// The verses read so far after the first, and where the reading stands.
struct List {
    also: Also,
    /// The chapter the next bare verse is in.
    chapter: Option<i32>,
    high: i32,
    at: usize,
    /// Whether the list ended the way a list does. One that only trails off is dropped.
    closed: bool,
}

impl List {
    /// Reads the "and 18", "to 18" or "- 18" that comes next. Adds the verse to the list, or
    /// gives it as the end of the range.
    fn read_last(&mut self, tokens: &[Token<'_>]) -> Option<i32> {
        let separator = self.at + usize::from(comma_at(tokens, self.at));
        let token = tokens.get(separator)?;
        // "Genesis 1:1, then chapter 2 verse 7" lists the next one too.
        let conjunction = token.is_word("and")
            || token.is_word("then") && tokens.get(separator + 1).is_some_and(chapter_word);
        // "to verse 18", "through to 20", "to the end of verse 18"
        let lead = (self.also.is_empty() && !conjunction)
            .then(|| range_lead(&tokens[separator..]))
            .flatten();
        let dash = self.also.is_empty() && token.kind == Kind::Dash;
        if !conjunction && !dash && lead.is_none() {
            return None;
        }
        let mut next = separator + lead.map_or(1, |(skip, said)| skip - usize::from(said));
        if conjunction {
            next = after_and(tokens, next);
        }
        let said_verse = tokens.get(next).is_some_and(verse_separator);
        next += usize::from(said_verse);
        if conjunction && self.chapter.is_some() {
            if let Some((other, verse, after)) = other_chapter(tokens, next) {
                // "Romans 3:23 and 6:23" names a verse in another chapter.
                self.closed = self.also.push(Some(other), verse);
                (self.chapter, self.at) = (Some(other), after);
                return None;
            }
        }
        let (last, after) = in_chapter(tokens, next, self.chapter)?;
        // "John 3:16 and 3 more things" is prose. "and 18", "and 18 says" and "and verse 18"
        // are verses. "and 2" after 16 is not a verse after it: it may be "2 Corinthians".
        let ended = tokens
            .get(after)
            .is_none_or(|tail| matches!(tail.kind, Kind::Comma | Kind::Stop));
        let prose = conjunction
            && !said_verse
            && (last <= self.high || last > self.high.saturating_add(10) && !ended);
        if prose || counted(tokens, after) {
            return None;
        }
        self.at = after;
        if conjunction && (self.high.checked_add(1) != Some(last) || !self.also.is_empty()) {
            // "16, 17 and 19" is a run and one more verse.
            self.closed = self.also.push(self.chapter, last);
            return None;
        }
        Some(last)
    }
}

/// The verses that `tokens` name from `after` on, where the first verse ended.
pub(super) fn verse_range(
    tokens: &[Token<'_>],
    first: i32,
    mut after: usize,
    chapter: Option<i32>,
) -> Address {
    // "8:28, um, and verse 29" reads as "8:28, and verse 29": a filler or an address between
    // the verses is passed over, leaving the comma that ends the run.
    let (run, words) = soft_run(tokens, after);
    if words > 0 {
        after += run - usize::from(comma_at(tokens, after + run - 1));
    }
    // "8:28, church, 5:8" may be a correction, so a comma alone no longer lists a verse.
    let softened = words > 0;
    let (top, after) = counted_up(tokens, first, after);
    let (also, high, at) = comma_list(tokens, top, after);
    let closed = also.is_empty();
    let mut verses = List {
        also,
        chapter,
        high,
        at,
        closed,
    };
    // "John 1:1, 1:14" says the chapter again before each verse.
    if let Some(now) = chapter.filter(|_| verses.also.is_empty() && !softened) {
        let (now, last, after_last) = list_on(&mut verses.also, now, at, |at, now| {
            comma_at(tokens, at)
                .then(|| listed_chapter(tokens, at + 1, now))
                .flatten()
        });
        (verses.chapter, verses.at) = (Some(now), after_last);
        verses.high = last.unwrap_or(high);
    }
    let end = verses
        .read_last(tokens)
        .or_else(|| (top != first).then_some(top));
    // "Hebrews 12:1 and 2, then chapter 13 verse 5" goes on to more verses.
    if let (true, Some(now)) = (verses.closed, verses.chapter) {
        list_on(&mut verses.also, now, verses.at, |at, now| {
            joined(tokens, at, now, !softened)
        });
    }
    Address::Verse {
        chapter,
        first,
        end,
        also: if verses.closed {
            verses.also
        } else {
            Also::NONE
        },
    }
}

fn comma_at(tokens: &[Token<'_>], at: usize) -> bool {
    tokens
        .get(at)
        .is_some_and(|token| token.kind == Kind::Comma)
}

/// Whether what follows a number at `after` makes it no verse: "and 6 sheep", "and 6 of the
/// sheep", "and 6:30". "verse 5 of Romans" is one said before its book.
fn counted(tokens: &[Token<'_>], after: usize) -> bool {
    tokens
        .get(after)
        .is_some_and(|tail| quantity_word(tail) || tail.is_word("of") || tail.kind == Kind::Colon)
}

/// "12 1, 2" and "16, 17 and 18" count up by one: a list read as a range. Gives its top and
/// where it ends.
fn counted_up(tokens: &[Token<'_>], first: i32, after: usize) -> (i32, usize) {
    let (mut top, mut after) = (first, after);
    while comma_at(tokens, after) {
        match explicit_verse_number(tokens, after + 1) {
            Some((next, end)) if top.checked_add(1) == Some(next) && !counted(tokens, end) => {
                (top, after) = (next, end);
            }
            _ => break,
        }
    }
    (top, after)
}

/// Where the number may stand after an "and" that ends at `next`: past the comma Whisper may
/// put there, an "also" and an address ("and, church, verse 17"). "and um 17" stays a card,
/// since a filler there may be a number that has not come yet.
fn after_and(tokens: &[Token<'_>], next: usize) -> usize {
    let mut next = next
        + tokens[next..]
            .iter()
            .take_while(|token| token.kind == Kind::Comma)
            .count();
    next += usize::from(tokens.get(next).is_some_and(|token| token.is_word("also")));
    let (run, words) = soft_run(tokens, next);
    let filler = tokens[next..next + run]
        .iter()
        .any(|token| matches!(token.kind, Kind::Word(word) if is_filler(word)));
    next + run * usize::from(words > 0 && !filler)
}

/// "verses 3, 5 and 9": numbers after commas, rising from `top`, that an "and" and one more
/// number close. Gives the list, its highest verse and where it ends, or nothing.
fn comma_list(tokens: &[Token<'_>], top: i32, after: usize) -> (Also, i32, usize) {
    let mut also = Also::NONE;
    let (mut high, mut at) = (top, after);
    while comma_at(tokens, at) {
        match explicit_verse_number(tokens, at + 1) {
            Some((next, after_next))
                if next > high
                    && tokens
                        .get(after_next)
                        .is_some_and(|tail| tail.kind == Kind::Comma || tail.is_word("and"))
                    && also.push(None, next) =>
            {
                (high, at) = (next, after_next);
            }
            _ => break,
        }
    }
    if also.is_empty() || closes_list(tokens, at) {
        (also, high, at)
    } else {
        (Also::NONE, top, after)
    }
}

/// Whether an "and" and a number close a list at `at`: "3, 5 and 9", "4, 5, and 7".
fn closes_list(tokens: &[Token<'_>], at: usize) -> bool {
    let at = at + usize::from(comma_at(tokens, at));
    tokens.get(at).is_some_and(|token| token.is_word("and"))
        && tokens[at + 1..]
            .iter()
            .find(|token| !token.is_any(&["also", "verse", "verses"]))
            .is_some_and(Token::is_number)
}

/// "6:23" at `at`, a chapter and verse said with a colon and nothing after them that makes
/// them a time or a count.
fn other_chapter(tokens: &[Token<'_>], at: usize) -> Option<(i32, i32, usize)> {
    // "and chapter 53 verse 3" says it in words.
    let said = tokens.get(at).is_some_and(chapter_word);
    let (chapter, colon) = consume_number_at(tokens, at + usize::from(said))?;
    let comma = usize::from(said && tokens.get(colon)?.kind == Kind::Comma);
    let separator = tokens.get(colon + comma)?;
    let marked = if said {
        verse_word(separator)
    } else {
        separator.kind == Kind::Colon
    };
    if !marked {
        return None;
    }
    let (verse, after) = explicit_verse_number(tokens, colon + comma + 1)?;
    // "and 4:32 say the same" is a verse. "and 6:30 on Sunday" and "and 4:30 pm" are not.
    (!counted(tokens, after) && !time_talk(tokens, after)).then_some((chapter, verse, after))
}

/// Adds each verse `next` reads from `at` on, in chapter `now` or the one it names, until it
/// reads none or the list is full. Gives the last chapter, the last verse and where it ends.
fn list_on(
    also: &mut Also,
    mut now: i32,
    mut at: usize,
    next: impl Fn(usize, i32) -> Option<(i32, i32, usize)>,
) -> (i32, Option<i32>, usize) {
    let mut last = None;
    while let Some((chapter, verse, after)) = next(at, now) {
        if !also.push(Some(chapter), verse) {
            break;
        }
        (now, last, at) = (chapter, Some(verse), after);
    }
    (now, last, at)
}

/// `other_chapter` after a comma or a joiner, where "10:30" with no word for the chapter is
/// more likely a time, unless it stays in the chapter `now`.
fn listed_chapter(tokens: &[Token<'_>], at: usize, now: i32) -> Option<(i32, i32, usize)> {
    let said = tokens.get(at).is_some_and(chapter_word);
    other_chapter(tokens, at)
        .filter(|&(chapter, verse, _)| said || chapter == now || !clock_like(chapter, verse))
}

/// A verse number at `at`. "and one fourteen" after John 1:1 is 1:14, said the way a
/// chapter and verse are read out together.
fn in_chapter(tokens: &[Token<'_>], at: usize, now: Option<i32>) -> Option<(i32, usize)> {
    match grouped_hundreds(tokens, at) {
        Some((number, end)) if now == Some(number / 100) && number % 100 > 0 => {
            Some((number % 100, end))
        }
        _ => explicit_verse_number(tokens, at),
    }
}

/// One more verse after a joiner at `at`: ", 1:12", "then chapter 13 verse 5", "and then
/// 4:7", "also verse 9", "as well as 2:10". A bare number is not one: "then 2 notices".
/// A comma alone joins only a chapter and verse, and only when `comma` allows it.
pub(super) fn joined(
    tokens: &[Token<'_>],
    at: usize,
    now: i32,
    comma: bool,
) -> Option<(i32, i32, usize)> {
    const JOINERS: &[&[&str]] = &[
        &["and", "then"],
        &["and", "also"],
        &["as", "well", "as"],
        &["and"],
        &["then"],
        &["also"],
    ];
    let commas = tokens[at.min(tokens.len())..]
        .iter()
        .take_while(|token| token.kind == Kind::Comma)
        .count();
    let start = at + commas;
    let words = JOINERS
        .iter()
        .find(|phrase| {
            phrase.iter().enumerate().all(|(offset, word)| {
                tokens
                    .get(start + offset)
                    .is_some_and(|token| token.is_word(word))
            })
        })
        .map_or(0, |phrase| phrase.len());
    if words == 0 && (commas == 0 || !comma) {
        return None;
    }
    let next = start + words;
    if !tokens.get(next).is_some_and(verse_word) {
        return listed_chapter(tokens, next, now);
    }
    let (verse, after) = explicit_verse_number(tokens, next + 1)?;
    // "verse 3, verse 8 and verse 12": a comma lists a verse said again only when the
    // list goes on, so "8:28, verse 29." stays a fix.
    if words == 0 && joined(tokens, after, now, comma).is_none() {
        return None;
    }
    (!counted(tokens, after) && verse > 0).then_some((now, verse, after))
}

/// Words that lead into the end of a range, said before a number.
pub(super) const RANGE_LEADS: &[&str] = &[
    "through to",
    "up to",
    "down to",
    "on to",
    "to",
    "through",
    "thru",
    "till",
    "until",
];

/// A range lead at the start of `tokens`: "to", "through to", "till", "until",
/// "down to", "up to", "on to" or "all the way to", then an optional "the end of" and
/// "verse" or "verses". Gives the tokens it takes and whether "verse" was said, but only
/// when a number follows, so "to chapter 5" is left alone.
pub(crate) fn range_lead(tokens: &[Token<'_>]) -> Option<(usize, bool)> {
    let word_at = |at: usize, words: &[&str]| tokens.get(at).is_some_and(|t| t.is_any(words));
    // "all the way to" and "all the way down to"
    let way = if word_at(0, &["all"]) && word_at(1, &["the"]) && word_at(2, &["way"]) {
        3 + usize::from(word_at(3, &["up", "down"]))
    } else {
        0
    };
    let first = tokens.get(way)?;
    let mut next = if first.is_any(&["to", "through", "thru", "till", "until"]) {
        way + 1 + usize::from(first.is_any(&["through", "thru"]) && word_at(way + 1, &["to"]))
    } else if way == 0 && first.is_any(&["up", "down", "on"]) && word_at(1, &["to"]) {
        2
    } else {
        return None;
    };
    // "to the end of verse 18"
    if word_at(next, &["the"]) && word_at(next + 1, &["end"]) && word_at(next + 2, &["of"]) {
        next += 3;
    }
    let said_verse = tokens.get(next).is_some_and(verse_word);
    next += usize::from(said_verse);
    tokens
        .get(next)
        .is_some_and(Token::is_number)
        .then_some((next, said_verse))
}

pub(crate) fn bare_verse(tokens: &[Token<'_>], allow_prose: bool) -> Option<Address> {
    let read_number = if allow_prose {
        explicit_verse_number
    } else {
        consume_number_at
    };
    let (first, after) = read_number(tokens, 0)?;
    let result = verse_range(tokens, first, after, None);
    let tail = tokens.get(after);
    let bounded = matches!(
        tail.map(|token| token.kind),
        None | Some(Kind::Comma | Kind::Stop)
    );
    let range = matches!(result, Address::Verse { end: Some(_), .. })
        || matches!(result, Address::Verse { also, .. } if !also.is_empty()
        );
    (range
        || bounded
        || (allow_prose && !tail.is_some_and(|token| quantity_word(token) || token.is_word("of"))))
    .then_some(result)
}
