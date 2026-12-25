use std::collections::VecDeque;
use std::ops::Range;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod between_names;
mod continued;
mod cues;
mod epistles;
mod formal_names;
mod held_verse;
mod mention;
mod named;
mod person_names;
mod said_numbers;
mod whole_chapters;

use crate::types::{Detection, DetectionSource, VerseRef};

use super::automaton::{BookMatch, BookMatcher};
use super::books::is_ambiguous_book;
use super::parser::{self, Address, Also, Carry, Talk, Token};
use super::sentences::prefix_before;
use super::translations::{early_translation_command, translation_command};
use super::verse_limits::verse_limit;
use between_names::{inside_a_match, pidgin_na};
pub(crate) use cues::song_word;
use cues::{ends_on_cue, song_talk, STAND_TALK};
use epistles::{family_mention, held_ordinal_john, is_hesitation, spoken_epistles};
use formal_names::{formal_names, goes_on_with_of};
use held_verse::{HeldVerse, Hold};
use named::CONFIDENCE_FUZZY_D1;
use person_names::NAME_BOOKS;

/// Verses in Psalm 119. A range that ends past this is a misheard number.
const LONGEST_CHAPTER: i32 = 176;

#[derive(Clone, Copy)]
struct Book {
    number: i32,
    name: &'static str,
    edits: usize,
}

impl Book {
    fn has_one_chapter(self) -> bool {
        verse_limit(self.number, 2).is_none()
    }
}

impl From<&BookMatch> for Book {
    fn from(found: &BookMatch) -> Self {
        Self {
            number: found.book_number,
            name: found.book_name,
            edits: found.distance,
        }
    }
}

/// The words being read: a fragment, with what was held before it in front.
#[derive(Clone, Copy)]
struct Line<'a> {
    text: &'a str,
    tokens: &'a [Token<'a>],
    now: Instant,
}

impl<'a> Line<'a> {
    /// The whole line, for a reference that goes on from the last one.
    fn heard(self) -> Heard<'a> {
        Heard {
            snippet: self.text,
            at: self.now,
        }
    }
}

/// The words a reference was read from, as its card shows them, and when they were said.
#[derive(Clone, Copy)]
struct Heard<'a> {
    snippet: &'a str,
    at: Instant,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Book,
    Chapter(i32),
    VerseValue(i32),
    Confirmed(i32),
}

impl Phase {
    fn chapter(self) -> Option<i32> {
        match self {
            Self::Book => None,
            Self::Chapter(chapter) | Self::VerseValue(chapter) | Self::Confirmed(chapter) => {
                Some(chapter)
            }
        }
    }
}

#[derive(Clone, Copy)]
#[allow(
    clippy::struct_excessive_bools,
    reason = "each flag is one plain fact about the last book"
)]
struct Anchor {
    book: Book,
    phase: Phase,
    at: Instant,
    /// The book was called for, as in "please turn to Isaiah", so a chapter
    /// in the next fragment shows as a card.
    called: bool,
    /// The book was a whole fragment with no cue, as in "John" then "3:16",
    /// so only a full chapter and verse can follow it.
    loose: bool,
    /// What came between this anchor and now, when no reference did.
    gap: Gap,
    /// A fragment of its own said "sorry" or "I mean", so the next number
    /// replaces the verse just read.
    fixing: bool,
    /// The verse was turned down or told of another time, so a fix to it is no call either.
    back: bool,
    /// The book came with no numbers, as in "The prophet Jeremiah." or "We are in Nehemiah
    /// this morning.", so only a fragment that opens on the chapter and gives a verse goes on
    /// from it: "Chapter 18, verse 4."
    strict: bool,
    /// A verse of the chapter, or the chapter itself, already went out.
    sent: bool,
}

impl Anchor {
    fn is_stale(&self, now: Instant) -> bool {
        let timeout = if matches!(self.phase, Phase::Confirmed(_)) {
            CONFIRMED_TIMEOUT
        } else {
            PENDING_TIMEOUT
        };
        now.duration_since(self.at) >= timeout
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Gap {
    Clear,
    /// A fragment with no reference.
    Talk,
    /// One of those was about standing, so the service moved on.
    Stood,
}

/// An ordinal said last in a fragment, for the book the next one may open with.
#[derive(Clone, Copy)]
struct HeldOrdinal {
    number: i32,
    at: Instant,
    joins: Joins,
}

/// Which books a held ordinal can number.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Joins {
    /// The last number of a verse list: only a book that has no unnumbered form.
    Loosely,
    /// "Our text is First".
    Any,
    /// "The first book of".
    Book,
    /// "The first epistle of" or 1ˢᵗ: only a letter. Number 0 is a letter said without one.
    Letter,
    /// "The first letter of Paul to the": only one of Paul's.
    Paul,
    /// "The first book", with its "of" still to come.
    BookToName,
}

const PENDING_TIMEOUT: Duration = Duration::from_secs(15);

const CONFIRMED_TIMEOUT: Duration = Duration::from_secs(60);

const ORDINAL_TIMEOUT: Duration = Duration::from_secs(10);

const REPEAT_WINDOW: Duration = Duration::from_millis(2_500);

/// Under the 0.80 the app needs to queue on its own, so the operator sees a
/// card and decides. Used where the words could mean something else.
const GUESS: f64 = 0.75;

/// Finds Bible references and carries a recent book or chapter across fragments.
pub struct DirectDetector {
    matcher: &'static BookMatcher,
    anchor: Option<Anchor>,
    recent_detections: VecDeque<VerseRef>,
    pending_ordinal: Option<HeldOrdinal>,
    /// When the last fragment with song talk arrived.
    song_talk_at: Option<Instant>,
    /// Token index of the first song-talk word in the fragment being read.
    first_song_talk: Option<usize>,
    /// When a fragment ended on a reading cue ("Our text is taken from"), so
    /// a book opening the next fragment counts as called for.
    cue_at: Option<Instant>,
    /// A verse said last in a fragment that ended on a filler or a hedge, when, and the words
    /// after it. It went out as a card, and comes back at full strength if the next fragment
    /// has no second verse and doesn't turn it down.
    held: Option<HeldVerse>,
    /// A whole chapter said with no verse yet, and when. The next fragment or a quiet room
    /// sends it, unless a verse in it comes first.
    pending_chapter: Option<(Detection, Instant)>,
    /// The last call named a whole chapter, not a verse of it.
    whole_chapter: bool,
    /// The sentence the last fragment left open, for "Last week we read" / "John 3:16".
    carry: Carry,
}

impl Default for DirectDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectDetector {
    pub fn new() -> Self {
        Self {
            matcher: BookMatcher::shared(),
            anchor: None,
            recent_detections: VecDeque::with_capacity(5),
            pending_ordinal: None,
            song_talk_at: None,
            first_song_talk: None,
            cue_at: None,
            held: None,
            pending_chapter: None,
            whole_chapter: false,
            carry: Carry::default(),
        }
    }

    /// Recent verses, newest first.
    pub fn recent_detections(&self) -> &VecDeque<VerseRef> {
        &self.recent_detections
    }

    /// Return the abbreviation of the Bible that finished words ask for, such as "NIV" for
    /// "read it in the New International Version".
    pub fn detect_translation_command(&self, text: &str) -> Option<String> {
        translation_command(text)
    }

    /// Like [`Self::detect_translation_command`], for words the provider may still add to.
    pub fn detect_early_translation_command(&self, text: &str) -> Option<String> {
        early_translation_command(text)
    }

    /// "Corinthians chapter 13" after Romans is another book, even though we
    /// can't tell which Corinthians, so Romans stops being the anchor.
    fn forget_other_family(&mut self, line: Line<'_>) {
        if let Some(members) = family_mention(line.tokens, line.text) {
            if !self
                .anchor
                .is_some_and(|anchor| members.contains(&anchor.book.number))
            {
                self.anchor = None;
            }
        }
    }

    /// "In Romans, Paul says" names another book with no number after it. A
    /// later "verse 8" is about that book, so the old one stops being the
    /// anchor. Near misses and lowercase common words ("mark", "job") don't
    /// count, since they are more likely plain talk.
    fn forget_named_book(&mut self, found: &BookMatch, text: &str) {
        // "Mark will read for us" is a person, but "as in Luke" is the book.
        let book_like = !NAME_BOOKS.contains(&found.book_number)
            || text[..found.start]
                .split_whitespace()
                .next_back()
                .is_some_and(|word| {
                    ["in", "of", "to", "from"]
                        .iter()
                        .any(|prep| word.eq_ignore_ascii_case(prep))
                });
        let named = found.distance == 0
            && book_like
            && (!is_ambiguous_book(found.book_number)
                || text[found.start..].starts_with(char::is_uppercase));
        if named
            && self
                .anchor
                .is_some_and(|anchor| anchor.book.number != found.book_number)
        {
            self.anchor = None;
        }
    }

    /// Detect Bible references in a transcript fragment.
    pub fn detect(&mut self, text: &str) -> Vec<Detection> {
        self.detect_at(text, Instant::now())
    }

    /// [`Self::detect`] at a given time, so tests can step past the timeouts.
    pub fn detect_at(&mut self, text: &str, now: Instant) -> Vec<Detection> {
        self.whole_chapter = false;
        let waiting = self
            .pending_chapter
            .take()
            .filter(|(_, at)| now.duration_since(*at) < parser::HOLD_LATE);
        let mut results = self.read_fragment(text, now);
        if let Some(waiting) = waiting {
            self.settle_chapter(waiting, text, &mut results);
        }
        results
    }

    fn read_fragment(&mut self, fragment: &str, now: Instant) -> Vec<Detection> {
        let (text, hold) = self.take_hold(fragment, now);
        self.carry.advance(fragment, now);
        if hold.as_ref().is_some_and(Hold::is_joined) {
            // The joined line already starts with the held fragment and the sentence before it.
            self.carry.forget_before();
        }
        let tokens = parser::tokenize_in_order(&text);
        let line = Line {
            text: &text,
            tokens: &tokens,
            now,
        };
        self.anchor = self.anchor.filter(|anchor| !anchor.is_stale(now));
        let ordinal = self
            .pending_ordinal
            .take()
            .filter(|held| now.duration_since(held.at) < ORDINAL_TIMEOUT)
            .filter(|held| held.joins != Joins::BookToName || goes_on_with_of(&tokens));
        let carried = self
            .cue_at
            .take()
            .is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT);
        let names = self.find_names(line, ordinal);
        // "Romans 8:28", then "let us sing Amazing Grace", then "verse 3" is
        // the hymn's verse, so song talk ends the reference.
        let is_song_talk = |&index: &usize| song_talk(&tokens, index);
        self.first_song_talk = (0..tokens.len()).find(is_song_talk);
        let last_song_talk = (0..tokens.len())
            .rfind(is_song_talk)
            .map(|index| tokens[index].start);
        if last_song_talk.is_some() {
            self.anchor = None;
        } else if names.is_empty() {
            if let Some(card) = self.repeat_or_step(line) {
                return vec![card];
            }
        }
        let mut results = Vec::new();
        let accepted = self.read_references(line, &names, (ordinal, carried), &mut results);
        if !accepted {
            self.hold_ordinal(line, ordinal.is_some());
            self.note_talk(&tokens);
        }
        if last_song_talk > names.last().map(|found| found.start) {
            self.anchor = None;
        }
        if (0..tokens.len())
            .filter(is_song_talk)
            .any(|index| !inside_a_match(&names, &tokens[index]))
        {
            self.song_talk_at = Some(now);
        }
        self.cue_at = ends_on_cue(&text, &tokens).then_some(now);
        self.held = self.settle_hold(line, fragment, hold, &mut results);
        results
    }

    /// The books named in the line, with "first" from the fragment before it joined on.
    fn find_names(&mut self, line: Line<'_>, ordinal: Option<HeldOrdinal>) -> Vec<BookMatch> {
        let Line { text, tokens, .. } = line;
        let mut names = self.matcher.find_books(text);
        // "the first epistle of", "um", "John 4 8": a hesitation holds it.
        if !tokens.is_empty() && tokens.iter().all(is_hesitation) {
            self.pending_ordinal = ordinal;
        }
        if let Some(HeldOrdinal { number, joins, .. }) = ordinal {
            if !matches!(joins, Joins::Loosely | Joins::Paul) {
                held_ordinal_john(&mut names, tokens, number, joins == Joins::Letter);
            }
        }
        spoken_epistles(&mut names, tokens, text);
        formal_names(
            &mut names,
            tokens,
            ordinal.map(|held| (held.number, held.joins)),
        );
        if names.is_empty() {
            self.letter_continues_john(tokens);
        }
        names
    }

    /// Reads what goes on from the last reference, then each book named, then a book said in a
    /// way only the words round it give away.
    fn read_references(
        &mut self,
        line: Line<'_>,
        names: &[BookMatch],
        (ordinal, carried): (Option<HeldOrdinal>, bool),
        results: &mut Vec<Detection>,
    ) -> bool {
        // Pidgin "na" is no book, so what it leads into is still the item before it.
        let first = names.iter().find(|found| !pidgin_na(line.text, found));
        let before_names = Line {
            tokens: prefix_before(line.tokens, first),
            ..line
        };
        self.forget_other_family(before_names);
        let continued = self.continue_reference(before_names, results);
        let by_name = self.named_references(line, names, carried, results);
        continued
            || by_name
            || self.loosely_named(line, ordinal.map(|held| held.number), results)
    }

    /// Notes a fragment that read as no reference, so a bare "verse 5" after it is less sure.
    fn note_talk(&mut self, tokens: &[Token<'_>]) {
        let Some(anchor) = self.anchor.as_mut().filter(|_| !tokens.is_empty()) else {
            return;
        };
        let stood = tokens.iter().any(|token| token.is_any(STAND_TALK));
        anchor.gap = if stood {
            Gap::Stood
        } else {
            anchor.gap.max(Gap::Talk)
        };
    }

    /// Forgets what a sermon left behind, so a hold never crosses sessions.
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// Keeps a book said with no numbers for "Chapter 4, verse 6." said next. A chapter
    /// already open, or the same book asked for, is kept instead.
    fn remember_name(&mut self, book: Book, now: Instant) {
        if self
            .anchor
            .is_some_and(|anchor| anchor.phase != Phase::Book || anchor.book.number == book.number)
        {
            return;
        }
        self.remember(book, Phase::Book, now);
        if let Some(anchor) = &mut self.anchor {
            anchor.strict = true;
        }
    }

    fn chapter_of(&self, book: Book) -> Option<i32> {
        self.anchor
            .filter(|anchor| anchor.book.number == book.number)
            .and_then(|anchor| anchor.phase.chapter())
    }

    fn remember(&mut self, book: Book, phase: Phase, at: Instant) {
        self.anchor = Some(Anchor {
            book,
            phase,
            at,
            called: false,
            loose: false,
            gap: Gap::Clear,
            fixing: false,
            back: false,
            strict: false,
            sent: matches!(phase, Phase::Confirmed(_)),
        });
    }

    /// Takes a reference in `book`: remembers where it leads and adds what it found to
    /// `results`. Returns false when the book has no such chapter or verse.
    fn accept(
        &mut self,
        book: Book,
        address: Address,
        heard: Heard<'_>,
        offer_chapter: Option<f64>,
        results: &mut Vec<Detection>,
    ) -> bool {
        match address {
            Address::Book => {
                self.remember(book, Phase::Book, heard.at);
                true
            }
            Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk,
            } => {
                if verse_limit(book.number, number).is_none() {
                    // "Jude 24" names a verse, since Jude has one chapter.
                    let verse = Address::one_verse(1, number);
                    return book.has_one_chapter()
                        && !awaiting_verse
                        && self.accept(book, verse, heard, None, results);
                }
                if awaiting_verse {
                    self.remember(book, Phase::VerseValue(number), heard.at);
                } else {
                    let placed = at_end || paused || talk != Talk::No;
                    let offer = offer_chapter.filter(|_| placed);
                    self.accept_chapter(book, number, heard, offer);
                }
                true
            }
            Address::Verse {
                chapter,
                first,
                end,
                also,
            } => {
                // A verse said with no chapter is only safe to place in a
                // book that has one chapter. Elsewhere, wait for the chapter.
                let chapter = chapter
                    .or_else(|| self.chapter_of(book))
                    .or(book.has_one_chapter().then_some(1));
                if let Some(chapter) = chapter {
                    self.accept_verse(book, (chapter, first, end), also, heard, results)
                } else {
                    self.remember(book, Phase::Book, heard.at);
                    true
                }
            }
        }
    }

    /// Remembers a chapter said with no verse, and keeps it waiting at `offer` in case none
    /// comes. A chapter a verse was just read from is still open, so it stays as it is.
    fn accept_chapter(&mut self, book: Book, number: i32, heard: Heard<'_>, offer: Option<f64>) {
        if self.anchor.is_some_and(|anchor| {
            anchor.book.number == book.number && anchor.phase == Phase::Confirmed(number)
        }) {
            return;
        }
        self.remember(book, Phase::Chapter(number), heard.at);
        if let Some(confidence) = offer {
            let chapter = reference(book, number, 1, None);
            let found = detection(chapter, confidence, heard.snippet.to_owned(), true);
            self.pending_chapter = Some((found, heard.at));
        }
    }

    /// Sends a verse, and those listed after it in `also`.
    fn accept_verse(
        &mut self,
        book: Book,
        (chapter, first, end): (i32, i32, Option<i32>),
        also: Also,
        heard: Heard<'_>,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(limit) = verse_limit(book.number, chapter) else {
            return false;
        };
        if !(1..=limit).contains(&first) {
            return false;
        }
        // "Psalm 23 verses 1 to 10" asks for the rest of the psalm.
        let end = end
            .filter(|&end| end <= LONGEST_CHAPTER)
            .map(|end| end.min(limit))
            .filter(|&end| end >= first);
        let verse = reference(book, chapter, first, end);
        let repeated = self.anchor.is_some_and(|anchor| {
            anchor.phase == Phase::Confirmed(chapter)
                && heard.at.duration_since(anchor.at) < REPEAT_WINDOW
                && self.recent_detections.front() == Some(&verse)
        });
        if !repeated {
            self.emit(verse, book.edits, heard.snippet, results);
        }
        // "and 6:23" moves on to that chapter, so a verse said next is read there.
        let mut last = chapter;
        for (said, verse) in also.iter() {
            let other = said.unwrap_or(chapter);
            let fits = verse_limit(book.number, other).is_some_and(|top| verse <= top);
            if verse >= 1 && fits && (other, verse) != (chapter, first) {
                let verse = reference(book, other, verse, None);
                self.emit(verse, book.edits, heard.snippet, results);
                last = other;
            }
        }
        self.remember(book, Phase::Confirmed(last), heard.at);
        true
    }

    /// Puts a verse in front of the recent ones, which stay at five.
    fn remember_verse(&mut self, verse: VerseRef) {
        self.recent_detections.push_front(verse);
        self.recent_detections.truncate(5);
    }

    /// Takes back what `range` of the results read, so the same verse said again is no repeat.
    fn take_back(&mut self, results: &mut Vec<Detection>, range: Range<usize>) {
        for dropped in results.drain(range) {
            self.recent_detections
                .retain(|verse| *verse != dropped.verse_ref);
        }
    }

    fn emit(&mut self, verse: VerseRef, edits: usize, text: &str, results: &mut Vec<Detection>) {
        if self.recent_detections.front() != Some(&verse) {
            self.remember_verse(verse.clone());
        }
        let confidence = match edits {
            0 => 1.0,
            1 => CONFIDENCE_FUZZY_D1,
            2 => 0.78,
            _ => 0.70,
        };
        results.push(detection(verse, confidence, text.to_owned(), false));
    }
}

/// Leaves `found` for the operator to choose: none of it goes on the schedule by itself.
fn only_cards(found: &mut [Detection]) {
    for card in found {
        card.confidence = card.confidence.min(GUESS);
    }
}

/// Marks verses read in a chapter these words didn't name.
fn from_memory(found: &mut [Detection]) {
    for verse in found {
        verse.from_memory = true;
    }
}

fn reference(book: Book, chapter: i32, verse_start: i32, verse_end: Option<i32>) -> VerseRef {
    VerseRef {
        book_number: book.number,
        book_name: book.name.to_owned(),
        chapter,
        verse_start,
        verse_end,
    }
}

fn detection(
    verse_ref: VerseRef,
    confidence: f64,
    transcript_snippet: String,
    is_chapter_only: bool,
) -> Detection {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    Detection {
        verse_ref,
        verse_id: None,
        confidence,
        source: DetectionSource::DirectReference,
        transcript_snippet,
        detected_at: u64::try_from(millis).unwrap_or(u64::MAX),
        is_chapter_only,
        from_memory: false,
    }
}

#[cfg(test)]
mod tests;
