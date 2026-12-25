//! What the preacher says to move the reading: "verse five", "next chapter", "let's go to
//! chapter 4".

use super::other_book::names_another_book;
use super::said_verse::named_verse;
use super::{BareNumberContext, ChapterChange, ReadingAdvance, ReadingMode, STALE_FRAGMENTS};
use crate::direct::parser::number_prefix;
use crate::direct::past_talk::points_back;
use crate::direct::sentences::{first_sentence, last_sentence};

impl ReadingMode {
    /// Looks for a chapter command such as "chapter N", "next chapter", or
    /// "previous chapter". Returns a [`ChapterChange`] when the text asks for
    /// a different chapter.
    ///
    /// Text ending in "chapter" with no number makes the next bare number
    /// count as a chapter.
    ///
    /// A chapter without a verse waits for the next fragment, which often
    /// names the verse, so verse 1 doesn't flash up first. Empty text leaves
    /// it waiting.
    ///
    /// A chapter of another book leaves this one: "Corinthians chapter 13" is
    /// no chapter of John, no waiting chapter opens on it, and "verse 4" after
    /// it is not this chapter's.
    pub fn check_chapter_command(&mut self, text: &str) -> Option<ChapterChange> {
        let lower = text.to_lowercase();
        let trimmed = lower.trim();
        if self.verses.is_empty() || trimmed.is_empty() {
            return None;
        }

        let held = self.pending_chapter.take();
        let called = self.parse_chapter_command(trimmed, held);
        if names_another_book(text, self.book_number) {
            log::info!("[READING] Left for a chapter of another book");
            self.miss(true);
            return None;
        }
        match called {
            Some(change) if change.start_verse.is_none() => {
                self.pending_chapter = Some(change.new_chapter);
                None
            }
            Some(change) => Some(change),
            None => held.map(|new_chapter| {
                let verse = verse_called_for(&trimmed.replace("verse verse ", "verse "));
                log::info!("[READING] Taking chapter {new_chapter}, verse {verse:?}");
                self.bare_number_context = BareNumberContext::None;
                ChapterChange {
                    book_number: self.book_number,
                    book_name: self.book_name.clone(),
                    new_chapter,
                    start_verse: verse,
                }
            }),
        }
    }

    /// `held` is the chapter waiting for its verse. A step counts from it, so
    /// "next chapter" twice moves two chapters.
    fn parse_chapter_command(&mut self, trimmed: &str, held: Option<i32>) -> Option<ChapterChange> {
        // "next chapter" and "previous chapter" are handled further down.
        let step = trimmed.contains("next") || trimmed.contains("previous");
        if !step && ["chapter", "chapter?", "chapter."].iter().any(|end| trimmed.ends_with(end)) {
            log::info!("[READING] Detected 'chapter' keyword without number - expecting chapter number next");
            self.bare_number_context = BareNumberContext::ExpectingChapter;
            return None; // No navigation yet, just set context
        }

        if self.bare_number_context != BareNumberContext::None {
            if let Some((first_num, rest)) = parse_number_and_rest(trimmed) {
                let rest_trimmed = rest.trim();

                match self.bare_number_context {
                    BareNumberContext::ExpectingChapter => {
                        // Two numbers, like "5 2", mean chapter 5 verse 2.
                        if let Some((second_num, rest_after_second)) = parse_number_and_rest(rest_trimmed) {
                            if rest_after_second.trim().is_empty() {
                                log::info!("[READING] Two numbers '{first_num} {second_num}' interpreted as chapter:verse (context: ExpectingChapter)");
                                self.bare_number_context = BareNumberContext::None;
                                return Some(ChapterChange {
                                    book_number: self.book_number,
                                    book_name: self.book_name.clone(),
                                    new_chapter: first_num,
                                    start_verse: Some(second_num),
                                });
                            }
                        }
                        else if rest_trimmed.is_empty() {
                            log::info!("[READING] Bare number {first_num} interpreted as chapter (context: ExpectingChapter)");
                            self.bare_number_context = BareNumberContext::ExpectingVerse;
                            return Some(ChapterChange {
                                book_number: self.book_number,
                                book_name: self.book_name.clone(),
                                new_chapter: first_num,
                                start_verse: None,
                            });
                        }
                    }
                    BareNumberContext::ExpectingVerse => {
                        if rest_trimmed.is_empty() {
                            log::info!("[READING] Bare number {first_num} interpreted as verse (context: ExpectingVerse)");
                            self.bare_number_context = BareNumberContext::None;
                            // check_verse_number_reference moves to the verse.
                            return None;
                        }
                    }
                    BareNumberContext::None => {}
                }
            }
        }

        if let Some((step, start_verse)) = chapter_step(trimmed) {
            if self.lost && held.is_none() {
                return None;
            }
            let new_chapter = held.unwrap_or(self.chapter) + step;
            if new_chapter < 1 {
                return None;
            }
            log::info!("[READING] Chapter step {step} detected → chapter {new_chapter}");
            return Some(ChapterChange {
                book_number: self.book_number,
                book_name: self.book_name.clone(),
                new_chapter,
                start_verse,
            });
        }

        // "chapter N", "chapter N verse M", or "N verse M" anywhere in the text.
        log::debug!("[READING] Attempting to extract chapter and verse from: {trimmed:?}");
        let (chapter_num, verse_num) = extract_chapter_and_verse(trimmed)?;
        log::debug!("[READING] Extracted: chapter={chapter_num}, verse={verse_num:?}");

        if chapter_num == self.chapter && verse_num.is_none() {
            log::debug!("[READING] Ignoring same chapter {chapter_num} without specific verse");
            self.lost = false;
            return None;
        }
        let asked = if verse_num.is_some() {
            let before = &trimmed[..trimmed.find("chapter ").unwrap_or_default()];
            let after = named_verse(&trimmed[before.len()..]).map_or("", |(_, _, after)| after);
            !points_back(before, after, true)
        } else {
            asks_for_chapter(trimmed, &self.book_name, self.reading_on())
        };
        if !asked {
            log::debug!("[READING] Chapter {chapter_num} is only talked of");
            return None;
        }

        if let Some(verse) = verse_num {
            log::info!("[READING] Chapter change command detected: chapter {chapter_num} verse {verse}");
            self.bare_number_context = BareNumberContext::None;
        } else {
            log::info!("[READING] Chapter change command detected: chapter {chapter_num}");
            self.bare_number_context = BareNumberContext::ExpectingVerse;
        }

        Some(ChapterChange {
            book_number: self.book_number,
            book_name: self.book_name.clone(),
            new_chapter: chapter_num,
            start_verse: verse_num,
        })
    }

    /// Handles verse navigation commands:
    /// - "verse three" or "verse 4" jumps to that verse.
    /// - "next" or "next verse" moves forward one.
    /// - "previous verse" or "go back" moves back one.
    /// - A bare number after a chapter change jumps to that verse.
    ///
    /// After a long pause it takes the word "verse". "Next" alone may be the next item by then.
    pub(super) fn check_verse_number_reference(&mut self, text: &str) -> Option<ReadingAdvance> {
        if self.lost {
            return None;
        }

        let lower = text.to_lowercase();
        let trimmed = lower.trim();
        if !self.active && !trimmed.contains("verse") {
            return None;
        }

        if self.bare_number_context == BareNumberContext::ExpectingVerse {
            if let Some((num, rest)) = parse_number_and_rest(trimmed) {
                if rest.trim().is_empty() {
                    log::info!("[READING] Bare number {num} interpreted as verse (context: ExpectingVerse)");
                    self.bare_number_context = BareNumberContext::None;
                    for (idx, v) in self.verses.iter().enumerate() {
                        if v.verse_number == num {
                            return self.advance_to(idx);
                        }
                    }
                    log::warn!("[READING] Verse {num} not found in loaded verses");
                    return None;
                }
            }
        }

        let command = command_words(trimmed);
        if matches!(command.as_str(), "next" | "next verse" | "next one" | "the next verse" | "the next one") {
            let next_idx = self.current_index + 1;
            if next_idx < self.verses.len() {
                log::info!("[READING] 'Next' command detected");
                return self.advance_to(next_idx);
            }
            return None;
        }

        if matches!(command.as_str(), "previous verse" | "previous one" | "the previous verse" | "go back") {
            if self.current_index > 0 {
                let prev_idx = self.current_index - 1;
                log::info!("[READING] 'Previous' command detected");
                return self.advance_to(prev_idx);
            }
            return None;
        }

        // Deepgram sometimes stutters, as in "verse verse four".
        let cleaned = trimmed
            .replace("verse verse ", "verse ")
            .replace("verses verses ", "verses ");

        let verse_num = verse_called_for(&cleaned)?;
        // A lone number while preaching, or straight after the passage was named, is more
        // likely an answer or a count than a verse. "Verse N" still works.
        let talking = self.preaching || self.only_named || self.stale >= STALE_FRAGMENTS;
        let named = cleaned.contains("verse");
        if talking && !named {
            return None;
        }

        for (idx, v) in self.verses.iter().enumerate() {
            if v.verse_number == verse_num {
                // Readers say the number of the verse they come to. Any other lone number is
                // an answer or a count.
                if !named && idx != self.current_index + 1 {
                    return None;
                }
                log::info!("[READING] Verse number reference detected: verse {verse_num}");
                return self.advance_to(idx);
            }
        }

        None
    }
}

/// Finds a verse number in phrases like "let's go to verse five", "give me
/// verse 4", or a single bare number like "3." or "five".
///
/// Returns `None` for two numbers like "5 2" or "five two".
/// `check_chapter_command` reads those as chapter 5 verse 2.
pub(super) fn extract_verse_number(text: &str) -> Option<i32> {
    if text.contains("verse ") || text.contains("verses ") {
        return named_verse(text).map(|(_, verse, _)| verse);
    }

    // "first N" only counts as the whole fragment.
    let text = text.strip_prefix("first ").unwrap_or(text);

    // A bare number counts only on its own, as in "Five." Numbers that start
    // a sentence ("One thing alone...") are not commands. Two numbers, like
    // "5 2", are left to check_chapter_command as chapter and verse.
    let (number, rest) = parse_number_and_rest(text)?;
    rest.trim_matches(|c: char| !c.is_alphanumeric())
        .is_empty()
        .then_some(number)
        .filter(|number| (1..=176).contains(number))
}

/// The verse of the open chapter that `text` asks for. "Last week we read verse 5" and "verse 5
/// of the next chapter" ask for none.
fn verse_called_for(text: &str) -> Option<i32> {
    const ELSEWHERE: &[&str] =
        &["next chapter", "previous chapter", "following chapter", "last chapter"];
    let Some((before, verse, after)) = named_verse(text) else {
        return extract_verse_number(text);
    };
    let sentence = [last_sentence(before), first_sentence(after)];
    let elsewhere = ELSEWHERE
        .iter()
        .any(|chapter| sentence.iter().any(|part| part.contains(chapter)));
    (!elsewhere && !points_back(before, after, true)).then_some(verse)
}

/// The words of a short spoken command, without punctuation or leading
/// fillers like "okay" and "now", and without a trailing "please".
fn command_words(text: &str) -> String {
    const FILLERS: &[&str] = &["okay", "ok", "now", "so", "and", "alright", "then", "right"];
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '\'' { c } else { ' ' })
        .collect();
    let mut words: Vec<&str> = cleaned.split_whitespace().collect();
    while words.first().is_some_and(|w| FILLERS.contains(w)) {
        words.remove(0);
    }
    if words.last() == Some(&"please") {
        words.pop();
    }
    words.join(" ")
}

/// +1 for "next chapter" and -1 for "previous chapter", said on their own
/// or after words like "sorry" or "let's go to the", with the verse said along
/// with it: "next chapter, verse 7". "We'll read that in the next chapter" is
/// not a command.
fn chapter_step(text: &str) -> Option<(i32, Option<i32>)> {
    const LEAD: &[&str] = &[
        "sorry", "okay", "ok", "now", "so", "and", "alright", "then", "right", "let's", "lets",
        "let", "us", "please", "go", "to", "the", "on", "turn", "move", "over", "read",
    ];
    const JOINS: &[&str] = &[
        "and", "then", "please", "now", "read", "reading", "from", "at", "start", "starting",
        "begin", "beginning", "look", "let's", "let", "us", "go", "to",
    ];
    let command = command_words(text);
    let mut words: Vec<&str> = command.split_whitespace().collect();
    while words.first().is_some_and(|w| LEAD.contains(w)) {
        words.remove(0);
    }
    let (step, rest) = match words.as_slice() {
        ["next", "chapter", rest @ ..] => (1, rest),
        ["previous", "chapter", rest @ ..] => (-1, rest),
        _ => return None,
    };
    if rest.is_empty() {
        return Some((step, None));
    }
    let named = rest.iter().find(|word| !JOINS.contains(word))?;
    if !["verse", "verses"].contains(named) {
        return None;
    }
    named_verse(text).map(|(_, verse, _)| (step, Some(verse)))
}

/// Whether the first "chapter N" of `text` asks to go there, as "let's go to chapter 4" and
/// "Chapter 4." do. "In chapter 4 Jesus meets a woman", "remember chapter 2" and "we'll look at
/// chapter 5 next week" only talk of it. `text` is lowercase and `book` is the one being read.
/// Once nobody is `reading_on`, "Chapter 7, begin with another hard word" is talk too.
fn asks_for_chapter(text: &str, book: &str, reading_on: bool) -> bool {
    const ORDERS: &[&str] = &[
        "let's", "lets", "let", "turn", "turning", "go", "going", "open", "read", "reading",
        "move", "moving", "look", "looking", "continue", "jump", "skip", "flip", "start", "begin",
        "take", "come", "coming", "back", "over", "follow", "join",
    ];
    /// Words that join an order to its chapter.
    const JOINS: &[&str] = &["to", "at", "from", "into", "with", "please", "now", "whole", "of"];
    /// Words before "we go" and "you go" that make it no order.
    const SUPPOSES: &[&str] = &[
        "if", "when", "whenever", "what", "where", "that", "which", "until", "before", "after",
        "once", "since", "while", "because",
    ];
    const OTHERS: &[&str] = &[
        "he", "she", "they", "it", "i", "who", "have", "had", "has", "was", "were", "been", "already", "just", "never",
        "not", "don't", "didn't", "i've", "we've", "you've",
    ];
    const FILLERS: &[&str] = &[
        "okay", "ok", "now", "so", "and", "alright", "then", "right", "the", "sorry", "please",
        "next", "book", "of", "same", "still",
    ];
    /// What says where the reading is, once the sentence ends on the chapter.
    const PLACES: &[&str] = &[
        "we", "are", "we're", "is", "it's", "this", "in", "from", "our", "your", "reading", "text",
        "bible", "bibles",
    ];
    /// What can follow a chapter that is only named, with no pause: how verses open, and who is
    /// asked to read. "Chapter 9 worries people" is talk.
    const CALL_AFTER: &[&str] = &[
        "now", "then", "the", "in", "when", "after", "for", "but", "therefore", "wherefore", "there",
        "i", "if", "o", "oh", "this", "these", "let", "blessed", "praise", "as", "so", "it", "he",
        "jesus", "paul", "moreover", "behold", "please", "with", "from", "where", "everybody",
        "everyone", "church", "together", "beginning", "starting", "verse", "verses",
    ];
    /// "Let's" and one of these is no order.
    const RECALLS: &[&str] = &["remember", "recall", "forget", "leave", "not", "say", "imagine"];
    const DAYS: &[&str] = &["week", "sunday", "sabbath", "time", "tomorrow", "yesterday", "later", "home", "tonight"];

    let text = text.replace('\u{2019}', "'");
    let Some(at) = text.find("chapter ") else { return false };
    let words = |said: &str| -> Vec<String> {
        said.split(|c: char| !c.is_alphanumeric() && c != '\'')
            .filter(|word| !word.is_empty())
            .map(str::to_string)
            .collect()
    };
    let is = |word: Option<&String>, list: &[&str]| word.is_some_and(|w| list.contains(&w.as_str()));
    let start = text[..at].rfind(['.', '?', '!']).map_or(0, |stop| stop + 1);
    let before = words(&text[start..at]);
    let Some((_, rest)) = parse_number_and_rest(&text[at + "chapter ".len()..]) else {
        return false;
    };
    let clause = rest.find(['.', '?', '!', ',', ';', ':']).unwrap_or(rest.len());
    let after = words(&rest[..clause]);
    if before.iter().any(|word| word == "home") || after.iter().take(3).any(|word| DAYS.contains(&word.as_str())) {
        return false;
    }

    let book = words(&book.to_lowercase());
    let plain = |word: &String| FILLERS.contains(&word.as_str()) || book.contains(word);
    let ends = after.is_empty() && !rest[clause..].starts_with([',', ';', ':']);
    if before.iter().all(|word| plain(word) || ends && PLACES.contains(&word.as_str())) {
        let next = words(&rest[clause..]);
        let alone = ends || next.is_empty() || reading_on || is(next.first(), CALL_AFTER);
        return after.is_empty() && alone || is(after.first(), CALL_AFTER);
    }
    // "Let's hear chapter 4", whatever the verb.
    if let [.., lets, verb] = before.as_slice() {
        if ["let's", "lets", "us"].contains(&lets.as_str()) && before.iter().any(|w| w.starts_with("let")) {
            return !is(Some(verb), RECALLS);
        }
    }

    let Some(order) = before.iter().rposition(|word| ORDERS.contains(&word.as_str())) else {
        return false;
    };
    let nth = |back: usize| order.checked_sub(back).and_then(|i| before.get(i));
    if is(nth(1), OTHERS)
        || is(nth(1), &["we"]) && is(nth(2), SUPPOSES)
        || is(nth(1), &["you"])
            && !is(nth(2), &["can", "could", "will", "would", "may", "please"])
            && !is(before.get(order + 2), &["me"])
        || before[..order].iter().any(|word| ["took", "takes", "used"].contains(&word.as_str()))
    {
        return false;
    }
    let last = before.len() - 1;
    // "Let's continue in chapter 5", where "the story we read in chapter 5" is talk.
    if is(before.get(last), &["in"]) {
        return before.iter().any(|word| ["let's", "lets", "let", "join"].contains(&word.as_str()))
            || is(nth(1), &["we", "we'll", "will", "shall"])
                && is(before.get(order), &["continue", "start", "begin"]);
    }
    order == last || is(before.get(last), JOINS) || before[order + 1..].iter().all(plain)
}

/// Reads a chapter and optional verse. "chapter 3" gives `(3, None)`.
/// "chapter 3 verse 5" and "3 verse 5" give `(3, Some(5))`.
pub(super) fn extract_chapter_and_verse(text: &str) -> Option<(i32, Option<i32>)> {
    if let Some(pos) = text.find("chapter ") {
        let rest = &text[pos + "chapter ".len()..];
        log::debug!("[EXTRACT] Found 'chapter', rest: {rest:?}");
        if let Some((chapter, rest_after_chapter)) = parse_number_and_rest(rest) {
            log::debug!("[EXTRACT] Parsed chapter={chapter}, rest_after_chapter: {rest_after_chapter:?}");
            let verse = named_verse(rest_after_chapter).map(|(_, verse, _)| verse);
            return Some((chapter, verse));
        }
    }

    // No "chapter" keyword, as in "3 verse 5". "verse" must follow the
    // number straight away, or "1 Corinthians 13 verse 4" reads as 1:4.
    if let Some((chapter, rest_after_number)) = parse_number_and_rest(text) {
        log::debug!("[EXTRACT] Number-first pattern: chapter={chapter}, rest: {rest_after_number:?}");
        let rest = rest_after_number.trim_start_matches(|c: char| c == ',' || c.is_whitespace());
        if rest.starts_with("verse ") {
            if let Some((_, verse, _)) = named_verse(rest) {
                return Some((chapter, Some(verse)));
            }
        }
    }

    None
}

/// Parses a number at the start of `text` and returns it with the rest of
/// the text.
fn parse_number_and_rest(text: &str) -> Option<(i32, &str)> {
    number_prefix(text)
}
