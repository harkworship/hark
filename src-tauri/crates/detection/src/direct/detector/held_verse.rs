//! A verse the next fragment may still finish, refuse or put right.

use std::time::{Duration, Instant};

use super::epistles::{ends_on_book_number, family_match};
use super::whole_chapters::CHAPTER_WAIT;
use super::{DirectDetector, GUESS};
use crate::direct::automaton::BookMatch;
use crate::direct::parser::{self, Token, HOLD_LATE, HOLD_WINDOW};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::token_span;
use crate::types::{Detection, VerseRef};

/// A verse waiting for the next fragment to refuse it: the sentence before it and what came
/// after it, so the release reads them as one fragment would.
pub(super) struct HeldVerse {
    pub(super) verse: Detection,
    pub(super) at: Instant,
    before: String,
    /// The held fragment from the verse's sentence on, as it was said.
    line: String,
    pub(super) tail: String,
    /// What was said after the held fragment while the hold stayed open.
    later: String,
    /// The held fragment ends on a number that the next book's name may own.
    ends_on_book: bool,
    /// What trails the verse is only a comma, a filler or an address, so a quiet room releases
    /// it, and the next fragment decides it up to [`HOLD_LATE`] when the room was not quiet.
    by_time: bool,
}

impl HeldVerse {
    /// How long the next fragment can still decide this hold. A hold that waits on more words
    /// ("not", "and", "sorry") is stale after [`HOLD_WINDOW`], as it was when a tick cleared it.
    pub(super) fn window(&self) -> Duration {
        if self.by_time {
            HOLD_LATE
        } else {
            HOLD_WINDOW
        }
    }
}

/// A fragment read with the held verse's fragment in front of it.
pub(super) struct Joined {
    pub(super) text: String,
    pub(super) verse: VerseRef,
    /// Where the held verse starts. What ends before it was sent with the held fragment.
    pub(super) held_at: usize,
}

impl DirectDetector {
    /// Whether a verse is held that a quiet room releases, so a timer can skip the rest. One
    /// that waits on more words ("not", "sorry") is not. A trailing "and" is held like a comma.
    pub fn is_holding(&self) -> bool {
        self.pending_chapter.is_some() || self.held.as_ref().is_some_and(|held| held.by_time)
    }

    /// Releases a hold that no fragment followed: [`HOLD_WINDOW`] has passed since the verse
    /// went out as a card, and what trailed it was only a comma, a filler or an address, so the
    /// speaker was done. It goes out as the next plain fragment would send it. Anything that
    /// asks for more ("not", "sorry") stays the card it is. A verse said with a trailing "and"
    /// goes out as a comma would, and "Hymn 72," then "and" holds nothing. Called from a
    /// timer, so with nothing held it does no work.
    /// A whole chapter no verse followed goes out once [`CHAPTER_WAIT`] has passed.
    pub fn release_held(&mut self, now: Instant) -> Vec<Detection> {
        let due = |(_, at): &mut (Detection, Instant)| now.duration_since(*at) >= CHAPTER_WAIT;
        let chapter = self.pending_chapter.take_if(due).and_then(|(chapter, at)| {
            (now.duration_since(at) < parser::HOLD_LATE).then_some(chapter)
        });
        let mut released = self.release_verse(now);
        // No fragment came after a waiting chapter, so it is the newest thing said even when a
        // verse held from before it goes out with it.
        if let Some(chapter) = chapter {
            released.insert(0, self.send_chapter(chapter, true));
        }
        released
    }

    fn release_verse(&mut self, now: Instant) -> Vec<Detection> {
        let Some(age) = self.held.as_ref().map(|held| now.duration_since(held.at)) else {
            return Vec::new();
        };
        if age < HOLD_WINDOW {
            return Vec::new();
        }
        let held = self.held.take();
        let Some(mut held) = held
            .filter(|held| age < HOLD_LATE && parser::verse_lapsed(&parser::tokenize(&held.tail)))
        else {
            return Vec::new();
        };
        if points_back(&held.before, &held.tail, true) {
            held.verse.confidence = held.verse.confidence.min(GUESS);
        }
        vec![held.verse]
    }

    /// The held fragment goes in front of the next one, so it is read as one line would be:
    /// "John 3:16, I mean" / "3:17", "John 3:16," / "no, not 3:16, 3:17", "Romans 8:28," /
    /// "we are not reading it". That read alone decides the held verse.
    pub(super) fn joined_with(held: &HeldVerse, text: &str) -> Joined {
        let before = held.before.trim();
        Joined {
            text: format!("{before} {}{} {text}", held.line, held.later),
            verse: held.verse.verse_ref.clone(),
            held_at: before.len() + 1,
        }
    }

    /// "Romans 12 1, 2" / "Corinthians 5 17" or "John 1 9": the 2 may be the next book's, which
    /// the pending ordinal decides when that fragment is read alone, so it is not joined.
    pub(super) fn opens_next_book(&self, held: &HeldVerse, text: &str) -> bool {
        if !held.later.is_empty() || !held.ends_on_book {
            return false;
        }
        let tokens = parser::tokenize(text);
        let book = self
            .matcher
            .find_books(text)
            .first()
            .map(|found| found.start);
        let family = family_match(&tokens, Some(2), None).map(|found| found.start);
        book.or(family)
            .is_some_and(|start| text[..start].trim().is_empty())
    }

    /// What a fragment that left the sentence open does to the hold it joined: a filler or
    /// "not", "and", "sorry" with no number yet keeps it for the next fragment. `None` once the
    /// joined line is complete.
    pub(super) fn still_open(
        mut held: HeldVerse,
        tokens: &[Token<'_>],
        text: &str,
    ) -> Option<HeldVerse> {
        held.tail = format!("{} {text}", held.tail);
        let said = parser::tokenize(&held.tail);
        let open = parser::only_trailing_words(tokens) && !parser::ends_on_refusal(tokens)
            || !said.iter().any(parser::Token::is_number) && parser::unfinished(&said);
        // A put-off ends the hold: the verse said again after it is a new call.
        if !open || parser::puts_off(tokens) == Some(parser::PutOff::Wait) {
            return None;
        }
        held.later = format!("{} {}", held.later, parser::without_fillers(text));
        held.by_time = parser::verse_lapsed(&said);
        Some(held)
    }

    /// "John 3 16, uh," is held as a card: "3 17" may come next and say why. The next fragment
    /// is read on the joined line, within the hold's window only. A verse the joined line gives
    /// at more than a guess goes out at full strength, once. Older, it stays the card it is.
    /// Returns what this fragment itself leaves held.
    pub(super) fn hold_trailing(
        &mut self,
        (tokens, text): (&[Token<'_>], &str),
        results: &mut [Detection],
        (now, after_fix, held, shift): (Instant, bool, Option<&VerseRef>, usize),
    ) -> Option<HeldVerse> {
        // A number said after a hymn word belongs to the hymn, not to this verse.
        let book_number = ends_on_book_number(tokens);
        // "sorry, 8" may go on ("38"), so it is a card and never queues. Said as "sorry," / "8"
        // it is the same fix, so a lone number after a held correction word counts too.
        let fixed = after_fix || parser::ends_on_fixed_number(tokens).is_some();
        let open = parser::trails_off(tokens) || fixed || book_number.is_some();
        // "the choir" ends a clause here, so the song talk in it is no sung call yet.
        let choir = |at: usize| at > 0 && at + 1 == tokens.len() && tokens[at - 1].is_word("the");
        if !(self.first_song_talk.is_none_or(choir) && open) {
            return None;
        }
        let last = results
            .iter_mut()
            .rev()
            .find(|found| !found.is_chapter_only)?;
        // A card is held only when a refusal or correction ends it: "not that one, sorry," goes
        // on with the verse that fixes it, as the same words said in one fragment would.
        if last.confidence <= GUESS && !parser::ends_on_marker_after_number(tokens) {
            return None;
        }
        // The held verse read again on the joined line was held with its own fragment already.
        let again = held == Some(&last.verse_ref) && !text.contains(&last.transcript_snippet);
        if again && !fixed && book_number.is_none() {
            return None;
        }
        let grabbed = (!fixed).then(|| {
            // The tokens are offset by `shift`, since they were read on the joined line.
            let number = tokens.iter().rposition(Token::is_number);
            let end = number.map_or(0, |at| tokens[at].end - shift);
            let tail = &tokens[number.map_or(0, |at| at + 1)..];
            let start = text.find(&last.transcript_snippet).unwrap_or(0);
            let before = parser::with_carry(&text[..start], self.carry.before());
            let line = tokens.partition_point(|token| token.start < shift + start);
            HeldVerse {
                verse: last.clone(),
                at: now,
                before: before.into_owned(),
                line: text[start..].to_owned(),
                tail: text[end..].to_owned(),
                later: String::new(),
                ends_on_book: ends_on_book_number(&tokens[line..]).is_some(),
                by_time: parser::verse_lapsed(tail),
            }
        });
        last.confidence = GUESS;
        // "Romans 12 1, 2" then "Corinthians 5 17": the 2 was the book's.
        if let Some(number) = book_number {
            self.pending_ordinal = Some((number, now, None));
        }
        grabbed
    }

    /// A book turned down by "not": what it read goes, and the items before it are cards.
    pub(super) fn turn_down(
        &mut self,
        results: &mut Vec<Detection>,
        (first, start): (usize, usize),
        taken: bool,
    ) {
        for dropped in results.drain(start..) {
            self.recent_detections
                .retain(|verse| *verse != dropped.verse_ref);
        }
        if taken {
            self.anchor = None;
        }
        for earlier in &mut results[first..] {
            earlier.confidence = earlier.confidence.min(GUESS);
        }
    }

    /// Whether the name `found` just read the very verse of an item in `earlier`. A verse read
    /// again is not sent twice, so what it read is the last one remembered.
    pub(super) fn read_again(&self, found: &BookMatch, earlier: &[Detection]) -> bool {
        self.recent_detections.front().is_some_and(|read| {
            read.book_number == found.book_number
                && earlier.iter().any(|was| was.verse_ref == *read)
        })
    }

    /// "John 3:16, not yet, now John 3:16": a verse put off is no repeat when said again.
    pub(super) fn forget_put_off(
        &mut self,
        results: &[Detection],
        from: usize,
        tokens: &[Token<'_>],
        (past, found): (Option<&BookMatch>, &BookMatch),
    ) {
        let Some(prev) = past else { return };
        if parser::puts_off(token_span(tokens, prev.end, found.start)).is_some() {
            let put = &results[from..];
            self.recent_detections
                .retain(|verse| put.iter().all(|gone| gone.verse_ref != *verse));
        }
    }
}
