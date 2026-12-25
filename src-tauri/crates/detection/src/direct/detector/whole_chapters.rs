//! Chapters called with no verse: when one is asked for whole, and when it is sent.

use std::time::{Duration, Instant};

use super::epistles::is_hesitation;
use super::{DirectDetector, Gap, Phase, GUESS};
use crate::direct::parser;
use crate::types::Detection;

/// A whole chapter asked for: "Let's read Psalm 23", "Turn to Romans 8", or the name alone as
/// its own sentence ("Psalm 23."). It is sure, so it goes on the schedule and starts reading
/// mode. A chapter named in passing ("as David says in Psalm 23") is a card at [`GUESS`].
pub(super) const SURE_CHAPTER: f64 = 0.90;

/// How long a whole chapter waits for a verse before a quiet room lets it go: "Romans 8." then
/// "verse 28" sends only the verse. The app's tick waits for 2 s of quiet too, and the next
/// fragment settles it sooner.
pub(super) const CHAPTER_WAIT: Duration = Duration::from_secs(2);

impl DirectDetector {
    /// Whether the newest of [`Self::recent_detections`] is a whole chapter the last call sent,
    /// so its first verse was not asked for by number.
    pub fn named_whole_chapter(&self) -> bool {
        self.whole_chapter
    }

    /// "Next chapter" was heard while `book` is read, so "verse 4" said next is in `chapter`.
    pub fn open_chapter(&mut self, book: i32, chapter: i32) {
        if let Some(anchor) = self.anchor.as_mut().filter(|anchor| {
            anchor.book.number == book && anchor.phase.chapter().is_some_and(|old| old != chapter)
        }) {
            anchor.phase = Phase::Confirmed(chapter);
            anchor.gap = Gap::Clear;
            anchor.sent = false;
        }
    }

    /// Reading mode moved on to `chapter:verse` of `book`. The newest verse heard follows it
    /// within the book, so "the next verse" steps on from where the room is.
    pub fn follow_reading(&mut self, book: i32, chapter: i32, verse: i32) {
        self.open_chapter(book, chapter);
        self.chapter_went_out(book, chapter);
        if let Some(front) = self
            .recent_detections
            .front_mut()
            .filter(|front| front.book_number == book)
        {
            front.chapter = chapter;
            front.verse_start = verse;
            front.verse_end = None;
        }
    }

    /// What a fragment does to a whole chapter said before it. A verse in that chapter, the
    /// chapter said again or another chapter of the book replaces it. "verse" with no number
    /// yet or an "um" keeps it waiting. Anything else sends it, ahead of what this fragment
    /// found, since it was said first.
    pub(super) fn settle_chapter(
        &mut self,
        (chapter, at): (Detection, Instant),
        text: &str,
        results: &mut Vec<Detection>,
    ) {
        let (book, number) = (chapter.verse_ref.book_number, chapter.verse_ref.chapter);
        let same = |found: &Detection| {
            found.verse_ref.book_number == book && found.verse_ref.chapter == number
        };
        let newer = self
            .pending_chapter
            .as_ref()
            .map(|(found, _)| found.verse_ref.book_number);
        let again = self
            .pending_chapter
            .as_ref()
            .is_some_and(|(found, _)| same(found));
        if results.iter().any(same) || again {
            return;
        }
        let asking = self.anchor.is_some_and(|anchor| {
            anchor.book.number == book && anchor.phase == Phase::VerseValue(number)
        });
        let tokens = parser::tokenize(text);
        if newer.is_none() && (asking || tokens.iter().all(is_hesitation)) {
            self.pending_chapter = Some((chapter, at));
            return;
        }
        // "Turn to Psalm 23," then "not this one": a fragment that opens by taking something
        // back leaves the chapter a card.
        let next = tokens.get(1);
        let taken_back = parser::refusal_head(&tokens) > 0
            || tokens
                .first()
                .is_some_and(|first| parser::leads_refusal(first, next))
            || parser::refusal_phrase_len(&tokens, 0) > 0
            || parser::correction_phrase_len(&tokens, 0) > 0;
        let mut chapter = chapter;
        // "Turn to Romans 5", then "I mean Romans 6": the newer chapter of the book is the one
        // meant, so the first goes out as a card.
        if taken_back || newer == Some(book) {
            chapter.confidence = chapter.confidence.min(GUESS);
        }
        let quiet = results.is_empty();
        results.insert(0, self.send_chapter(chapter, quiet));
    }

    /// The operator has had a verse of the chapter the anchor is at, or the chapter itself.
    fn chapter_went_out(&mut self, book: i32, chapter: i32) {
        if let Some(anchor) = self.anchor.as_mut().filter(|anchor| {
            anchor.book.number == book && anchor.phase.chapter() == Some(chapter)
        }) {
            anchor.sent = true;
        }
    }

    /// A sure chapter is the newest reference when nothing came after it, so reading mode
    /// starts from its first verse.
    pub(super) fn send_chapter(&mut self, chapter: Detection, newest: bool) -> Detection {
        self.chapter_went_out(chapter.verse_ref.book_number, chapter.verse_ref.chapter);
        if newest && chapter.confidence > GUESS {
            self.remember_verse(chapter.verse_ref.clone());
            self.whole_chapter = true;
        }
        chapter
    }
}
