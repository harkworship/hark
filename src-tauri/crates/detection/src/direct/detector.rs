use std::collections::VecDeque;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod between_names;
mod continued;
mod cues;
mod epistles;
mod held_verse;
mod named;
mod person_names;
mod said_numbers;
mod whole_chapters;

use crate::types::{Detection, DetectionSource, VerseRef};

use super::automaton::{BookMatch, BookMatcher};
use super::parser::{self, Address, Also, Carry, Talk, Token, HOLD_LATE};
use super::sentences::{find_ascii_ci_word, prefix_before};
use super::translations::translation_command;
use super::verse_limits::verse_limit;
use between_names::{inside_a_match, pidgin_na};
use continued::{NEXT_VERSE_PHRASES, PREVIOUS_VERSE_PHRASES};
use cues::{ends_on_cue, scripture_cue, song_talk, STAND_TALK};
use epistles::{family_match, family_mention, held_ordinal_john, is_hesitation, spoken_epistles};
use held_verse::HeldVerse;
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

impl From<&BookMatch> for Book {
    fn from(found: &BookMatch) -> Self {
        Self {
            number: found.book_number,
            name: found.book_name,
            edits: found.distance,
        }
    }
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
#[allow(clippy::struct_excessive_bools)] // each flag is one plain fact about the last book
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
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Gap {
    Clear,
    /// A fragment with no reference.
    Talk,
    /// One of those was about standing, so the service moved on.
    Stood,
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
    /// An ordinal said last in a fragment, and whether it came with "epistle"
    /// or "letter" (or as 1ˢᵗ), so the book after it can only be an epistle.
    /// `None` for the last number of a verse list, which only joins a book
    /// that has no unnumbered form.
    pending_ordinal: Option<(i32, Instant, Option<bool>)>,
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

    /// Return the translation abbreviation, such as "NIV", if the transcript
    /// asks to switch translation.
    ///
    /// Matches full phrases like "new international version" and bare
    /// abbreviations like "NIV" as standalone words.
    pub fn detect_translation_command(&self, text: &str) -> Option<String> {
        translation_command(text)
    }

    /// "Corinthians chapter 13" after Romans is another book, even though we
    /// can't tell which Corinthians, so Romans stops being the anchor.
    fn forget_other_family(&mut self, tokens: &[Token<'_>], text: &str) {
        if let Some(members) = family_mention(tokens, text) {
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
                    ["in", "of", "to", "from"].iter().any(|prep| word.eq_ignore_ascii_case(prep))
                });
        let named = found.distance == 0
            && book_like
            && (!super::books::is_ambiguous_book(found.book_number)
                || text[found.start..].starts_with(char::is_uppercase));
        if named && self.anchor.is_some_and(|anchor| anchor.book.number != found.book_number) {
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

    #[allow(clippy::too_many_lines)] // one pass over the fragment keeps the cost flat
    fn read_fragment(&mut self, text: &str, now: Instant) -> Vec<Detection> {
        let fragment = text;
        // "Turn to John 3:16 and" held, then a verse number said after a pause: the end of the
        // range, so the joined line is read, but only ever as a card.
        let late_end = self.held.as_ref().is_some_and(|held| {
            let age = now.duration_since(held.at);
            (held.window()..HOLD_LATE).contains(&age)
                && text.trim_start().starts_with(|ch: char| ch.is_ascii_digit())
                && parser::ends_on(&held.tail, "and")
        });
        let earlier = self
            .held
            .take()
            .filter(|held| late_end || now.duration_since(held.at) < held.window());
        let joined = earlier
            .as_ref()
            .filter(|held| !self.opens_next_book(held, text))
            .map(|held| Self::joined_with(held, text));
        if let Some(joined) = &joined {
            // Read again with the fix, so the held verse is no repeat of itself.
            self.recent_detections.retain(|recent| *recent != joined.verse);
        }
        self.carry.advance(text, now);
        if joined.is_some() {
            // The joined line already starts with the held fragment and the sentence before it.
            self.carry.forget_before();
        }
        let text = joined.as_ref().map_or(text, |joined| joined.text.as_str());
        self.anchor = self.anchor.filter(|anchor| {
            let timeout = if matches!(anchor.phase, Phase::Confirmed(_)) {
                CONFIRMED_TIMEOUT
            } else {
                PENDING_TIMEOUT
            };
            now.duration_since(anchor.at) < timeout
        });
        let previous_ordinal = self
            .pending_ordinal
            .take()
            .filter(|&(_, at, _)| now.duration_since(at) < ORDINAL_TIMEOUT);
        let carried = self
            .cue_at
            .take()
            .is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT);
        let mut matches = self.matcher.find_books(text);
        let tokens = parser::tokenize(text);
        // "the first epistle of", "um", "John 4 8": a hesitation holds it.
        if !tokens.is_empty() && tokens.iter().all(is_hesitation) {
            self.pending_ordinal = previous_ordinal;
        }
        if let Some((ordinal, _, Some(letter))) = previous_ordinal {
            held_ordinal_john(&mut matches, &tokens, ordinal, letter);
        }
        spoken_epistles(&mut matches, &tokens, text);
        if matches.is_empty() {
            self.letter_continues_john(&tokens);
        }
        // "Romans 8:28", then "let us sing Amazing Grace", then "verse 3" is
        // the hymn's verse, so song talk ends the reference.
        self.first_song_talk = (0..tokens.len()).position(|index| song_talk(&tokens, index));
        let song_talk_start = (0..tokens.len())
            .rposition(|index| song_talk(&tokens, index))
            .map(|index| tokens[index].start);
        let confirmed = self
            .anchor
            .is_some_and(|anchor| matches!(anchor.phase, Phase::Confirmed(_)));
        if let Some(reference) = self.recent_detections.front().filter(|_| confirmed) {
            if matches.is_empty()
                && song_talk_start.is_none()
                && PREVIOUS_VERSE_PHRASES
                    .iter()
                    .any(|phrase| find_ascii_ci_word(text, phrase).is_some())
            {
                return vec![detection(reference.clone(), GUESS, text.to_owned(), false)];
            }
            // "Romans 12:1", then "now the next verse": the one after it, as a card.
            let next = reference.verse_end.unwrap_or(reference.verse_start) + 1;
            let stepped = matches.is_empty()
                && song_talk_start.is_none()
                && !tokens.iter().any(Token::is_number)
                && NEXT_VERSE_PHRASES.iter().any(|phrase| find_ascii_ci_word(text, phrase).is_some())
                && verse_limit(reference.book_number, reference.chapter).is_some_and(|top| next <= top);
            if stepped {
                let verse = VerseRef { verse_start: next, verse_end: None, ..reference.clone() };
                self.recent_detections.push_front(verse.clone());
                self.recent_detections.truncate(5);
                return vec![detection(verse, GUESS, text.to_owned(), false)];
            }
        }

        if song_talk_start.is_some() {
            self.anchor = None;
        }
        // Pidgin "na" is no book, so what it leads into is still the item before it.
        let before_books =
            prefix_before(&tokens, matches.iter().find(|found| !pidgin_na(text, found)));
        self.forget_other_family(before_books, text);
        let mut results = Vec::new();
        let mut accepted = self.continue_reference(before_books, text, now, &mut results);
        accepted |= self.named_references(&matches, &tokens, (text, carried), now, &mut results);

        if !accepted {
            let book = self.anchor.map(|anchor| anchor.book.number);
            if let Some(found) =
                family_match(&tokens, previous_ordinal.map(|(number, ..)| number), book)
                    .or_else(|| super::fuzzy::find_book(text, &tokens, book))
            {
                let cue = scripture_cue(&text[..found.start]);
                accepted = self.named_reference(
                    &found,
                    &tokens,
                    text.len(),
                    text,
                    cue,
                    now,
                    &mut results,
                );
            }
        }
        if !accepted {
            self.hold_ordinal(&tokens, text, previous_ordinal.is_some(), now);
            if let Some(anchor) = self.anchor.as_mut().filter(|_| !tokens.is_empty()) {
                let stood = tokens.iter().any(|token| token.is_any(STAND_TALK));
                anchor.gap = if stood { Gap::Stood } else { anchor.gap.max(Gap::Talk) };
            }
        }
        if song_talk_start > matches.last().map(|found| found.start) {
            self.anchor = None;
        }
        if (0..tokens.len())
            .any(|index| song_talk(&tokens, index) && !inside_a_match(&matches, &tokens[index]))
        {
            self.song_talk_at = Some(now);
        }
        self.cue_at = ends_on_cue(text, &tokens).then_some(now);
        // What holds the next fragment is what this one said, not the joined line: its tokens
        // are the last ones of the joined line, which ends with the fragment.
        let shift = text.len() - fragment.len();
        let own = tokens.partition_point(|token| token.start < shift);
        let said = (&tokens[own..], fragment);
        let after_fix = parser::fix_number(said.0).is_some()
            && earlier.as_ref().is_some_and(|held| parser::ends_on_correction(&held.tail));
        let held = earlier.as_ref().map(|held| &held.verse.verse_ref);
        let grabbed = self.hold_trailing(said, &mut results, (now, after_fix, held, shift));
        // The card for the held verse is already up. What the held fragment said before it went
        // out with that fragment, and the joined line alone decides whether the verse goes out
        // again at full strength.
        // "Romans 8:28, and" / "1" / "Corinthians 13:4": a lone 1, 2 or 3 after "and" may open
        // the next book, which the joined line cannot say.
        if earlier.as_ref().is_some_and(|held| parser::ends_on(&held.tail, "and")) {
            let word = fragment.trim_matches(|c: char| !c.is_alphanumeric());
            let spoken = parser::ordinal(word).filter(|n| (1..=3).contains(n));
            if let Some(number) = parser::only_number(said.0).filter(|n| (1..=3).contains(n)) {
                self.pending_ordinal = Some((number, now, None));
            } else if let Some(number) = spoken {
                self.pending_ordinal = Some((number, now, Some(false)));
            }
        }
        let linked = earlier.as_ref().is_some_and(|held| {
            parser::ends_on(&held.tail, "and") || parser::opens_with_connector(said.0)
        });
        let kept = earlier.and_then(|held| Self::still_open(held, said.0, fragment));
        // A refusal that closes the hold is no reason to send the verse it refused.
        let refused = joined.is_some()
            && (parser::ends_on_refusal(said.0) || parser::puts_off(said.0).is_some());
        if let Some(joined) = joined {
            // Results come in text order, so each one is looked for after the one before it.
            // A reference said again after the hold is then judged where it was said, not by
            // its first twin among the words that already went out.
            let mut from = 0;
            let mut sent = |found: &Detection| {
                let snippet = &found.transcript_snippet;
                let at = joined.text[from..].find(snippet).map(|at| at + from);
                let at = at.or_else(|| joined.text.find(snippet));
                if let Some(at) = at {
                    from = at + joined.text[at..].chars().next().map_or(0, char::len_utf8);
                }
                at.is_some_and(|at| at + snippet.len() <= joined.held_at)
            };
            // The newest sure verse wins: a held one is dropped when this fragment names another,
            // unless an "and" joined them.
            let newer = !linked
                && results.iter().any(|found| {
                    let (new, held) = (&found.verse_ref, &joined.verse);
                    let other = (new.book_number, new.chapter) != (held.book_number, held.chapter);
                    !sent(found) && other && found.confidence > GUESS
                });
            let waits = kept.is_some() || refused || newer;
            // A verse put off is no repeat when it is said again.
            if refused {
                self.recent_detections.retain(|recent| *recent != joined.verse);
                self.anchor = None;
                self.carry.forget_open();
            }
            results.retain(|found| {
                !sent(found)
                    && (found.verse_ref != joined.verse || !waits && found.confidence > GUESS)
            });
        }
        if late_end {
            for found in &mut results {
                found.confidence = found.confidence.min(GUESS);
            }
        }
        self.held = grabbed.or(kept);
        results
    }

    /// Forgets what a sermon left behind, so a hold never crosses sessions.
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// Keeps a book said with no numbers for "Chapter 4, verse 6." said next. A chapter
    /// already open, or the same book asked for, is kept instead.
    fn remember_name(&mut self, book: Book, now: Instant) {
        if self.anchor.is_some_and(|anchor| {
            anchor.phase != Phase::Book || anchor.book.number == book.number
        }) {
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
        });
    }

    fn accept(
        &mut self,
        book: Book,
        address: Address,
        text: &str,
        now: Instant,
        offer_chapter: Option<f64>,
        results: &mut Vec<Detection>,
    ) -> bool {
        match address {
            Address::Book => self.remember(book, Phase::Book, now),
            Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk,
            } => {
                if verse_limit(book.number, number).is_none() {
                    // "Jude 24" names a verse, since Jude has one chapter.
                    let single = verse_limit(book.number, 2).is_none();
                    return single
                        && !awaiting_verse
                        && self.accept(
                            book,
                            Address::Verse {
                                chapter: Some(1),
                                first: number,
                                end: None,
                                also: Also::NONE,
                            },
                            text,
                            now,
                            None,
                            results,
                        );
                }
                if !awaiting_verse
                    && self.anchor.is_some_and(|anchor| {
                        anchor.book.number == book.number
                            && anchor.phase == Phase::Confirmed(number)
                    })
                {
                    return true;
                }
                self.remember(
                    book,
                    if awaiting_verse {
                        Phase::VerseValue(number)
                    } else {
                        Phase::Chapter(number)
                    },
                    now,
                );
                let placed = (at_end || paused || talk != Talk::No) && !awaiting_verse;
                if let Some(confidence) = offer_chapter.filter(|_| placed) {
                    let chapter = reference(book, number, 1, None);
                    let found = detection(chapter, confidence, text.to_owned(), true);
                    self.pending_chapter = Some((found, now));
                }
            }
            Address::Verse {
                chapter,
                first,
                end,
                also,
            } => {
                // A verse said with no chapter is only safe to place in a
                // book that has one chapter. Elsewhere, wait for the chapter.
                let single = verse_limit(book.number, 2).is_none();
                let Some(chapter) = chapter
                    .or_else(|| self.chapter_of(book))
                    .or(single.then_some(1))
                else {
                    self.remember(book, Phase::Book, now);
                    return true;
                };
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
                        && now.duration_since(anchor.at) < REPEAT_WINDOW
                        && self.recent_detections.front() == Some(&verse)
                });
                if !repeated {
                    self.emit(verse, book.edits, text, results);
                }
                // "and 6:23" moves on to that chapter, so a verse said next is read there.
                let mut last = chapter;
                for (said, verse) in also.iter() {
                    let other = said.unwrap_or(chapter);
                    let fits = verse_limit(book.number, other).is_some_and(|top| verse <= top);
                    if verse >= 1 && fits && (other, verse) != (chapter, first) {
                        self.emit(reference(book, other, verse, None), book.edits, text, results);
                        last = other;
                    }
                }
                self.remember(book, Phase::Confirmed(last), now);
            }
        }
        true
    }

    fn emit(&mut self, verse: VerseRef, edits: usize, text: &str, results: &mut Vec<Detection>) {
        if self.recent_detections.front() != Some(&verse) {
            if self.recent_detections.len() == 5 {
                self.recent_detections.pop_back();
            }
            self.recent_detections.push_front(verse.clone());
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
    }
}

#[cfg(test)]
mod tests;
