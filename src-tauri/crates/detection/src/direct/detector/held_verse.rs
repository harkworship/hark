//! A verse the next fragment may still finish, refuse or put right.

use std::borrow::Cow;
use std::time::{Duration, Instant};

use super::epistles::{ends_on_book_number, family_match};
use super::whole_chapters::CHAPTER_WAIT;
use super::{only_cards, DirectDetector, Line, GUESS};
use crate::direct::automaton::BookMatch;
use crate::direct::parser::{self, Token, HOLD_LATE, HOLD_WINDOW};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::token_span;
use crate::types::{Detection, VerseRef};

/// A verse waiting for the next fragment to refuse it: the sentence before it and what came
/// after it, so the release reads them as one fragment would.
pub(super) struct HeldVerse {
    verse: Detection,
    at: Instant,
    before: String,
    /// The held fragment from the verse's sentence on, as it was said.
    line: String,
    tail: String,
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
    fn window(&self) -> Duration {
        if self.by_time {
            HOLD_LATE
        } else {
            HOLD_WINDOW
        }
    }
}

/// A held verse, taken up by the fragment after it.
pub(super) struct Hold {
    held: HeldVerse,
    /// Where the held verse starts on the line that joins the two. What ends before it was sent
    /// with the held fragment. `None` when the fragment opens the next book, so it is read alone.
    held_at: Option<usize>,
    /// "Turn to John 3:16 and" held, then a verse number said after a pause: the end of the
    /// range, so the joined line is read, but only ever as a card.
    late_end: bool,
}

impl Hold {
    /// Whether the fragment is read with the held one in front of it.
    pub(super) fn is_joined(&self) -> bool {
        self.held_at.is_some()
    }
}

/// What the newest fragment itself said, without the held line in front of it.
#[derive(Clone, Copy)]
struct Said<'a> {
    text: &'a str,
    /// Its tokens, as they were read on the joined line.
    tokens: &'a [Token<'a>],
    /// Where the fragment starts on that line, so by how much its tokens are off.
    shift: usize,
    now: Instant,
}

/// Goes over the results of a joined line and says which ones went out with the held fragment.
/// They come in text order, so each one is looked for after the one before it. A reference said
/// again after the hold is then judged where it was said, not by its first twin among the words
/// that already went out.
struct AlreadySent<'a> {
    line: &'a str,
    held_at: usize,
    from: usize,
}

impl AlreadySent<'_> {
    fn has(&mut self, found: &Detection) -> bool {
        let text = self.line;
        let snippet = &found.transcript_snippet;
        let after = text[self.from..].find(snippet).map(|at| at + self.from);
        let Some(at) = after.or_else(|| text.find(snippet)) else {
            return false;
        };
        self.from = at + text[at..].chars().next().map_or(0, char::len_utf8);
        at + snippet.len() <= self.held_at
    }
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

    /// Takes up the held verse for `fragment`, if it came in time to decide it. Returns the line
    /// to read too: the fragment, with the held one in front when the two go together.
    pub(super) fn take_hold<'a>(
        &mut self,
        fragment: &'a str,
        now: Instant,
    ) -> (Cow<'a, str>, Option<Hold>) {
        let Some(held) = self.held.take() else {
            return (fragment.into(), None);
        };
        let age = now.duration_since(held.at);
        let late_end = (held.window()..HOLD_LATE).contains(&age)
            && fragment
                .trim_start()
                .starts_with(|ch: char| ch.is_ascii_digit())
            && parser::ends_on(&held.tail, "and");
        if !late_end && age >= held.window() {
            return (fragment.into(), None);
        }
        let (line, held_at) = if self.opens_next_book(&held, fragment) {
            (fragment.into(), None)
        } else {
            // Read again with the fix, so the held verse is no repeat of itself.
            self.recent_detections
                .retain(|recent| *recent != held.verse.verse_ref);
            let (line, held_at) = Self::joined_with(&held, fragment);
            (line.into(), Some(held_at))
        };
        let taken = Hold {
            held,
            held_at,
            late_end,
        };
        (line, Some(taken))
    }

    /// Settles the hold the fragment took up, now that its line is read, and returns what is
    /// held for the next one.
    pub(super) fn settle_hold(
        &mut self,
        line: Line<'_>,
        fragment: &str,
        hold: Option<Hold>,
        results: &mut Vec<Detection>,
    ) -> Option<HeldVerse> {
        // What holds the next fragment is what this one said, not the joined line: its tokens
        // are the last ones of the joined line, which ends with the fragment.
        let shift = line.text.len() - fragment.len();
        let own = line.tokens.partition_point(|token| token.start < shift);
        let said = Said {
            text: fragment,
            tokens: &line.tokens[own..],
            shift,
            now: line.now,
        };
        let grabbed = self.hold_trailing(said, hold.as_ref().map(|hold| &hold.held), results);
        let kept = hold.and_then(|hold| self.settle_held(hold, line, said, results));
        grabbed.or(kept)
    }

    /// The card for the held verse is already up. What the held fragment said before it went
    /// out with that fragment, and the joined line alone decides whether the verse goes out
    /// again at full strength. Returns the hold when the sentence is still open.
    fn settle_held(
        &mut self,
        hold: Hold,
        line: Line<'_>,
        said: Said<'_>,
        results: &mut Vec<Detection>,
    ) -> Option<HeldVerse> {
        let after_and = parser::ends_on(&hold.held.tail, "and");
        if after_and {
            self.hold_lone_number(said);
        }
        let linked = after_and || parser::opens_with_connector(said.tokens);
        let verse = hold.held.verse.verse_ref.clone();
        let kept = Self::still_open(hold.held, said.tokens, said.text);
        if let Some(held_at) = hold.held_at {
            let sent = AlreadySent {
                line: line.text,
                held_at,
                from: 0,
            };
            self.drop_sent(&verse, sent, said, (linked, kept.is_some()), results);
        }
        if hold.late_end {
            only_cards(results);
        }
        kept
    }

    /// "Romans 8:28, and" / "1" / "Corinthians 13:4": a lone 1, 2 or 3 after "and" may open
    /// the next book, which the joined line cannot say.
    fn hold_lone_number(&mut self, said: Said<'_>) {
        let of_a_book = |number: &i32| (1..=3).contains(number);
        let word = said.text.trim_matches(|c: char| !c.is_alphanumeric());
        if let Some(number) = parser::only_number(said.tokens).filter(of_a_book) {
            self.pending_ordinal = Some((number, said.now, None));
        } else if let Some(number) = parser::ordinal(word).filter(of_a_book) {
            self.pending_ordinal = Some((number, said.now, Some(false)));
        }
    }

    /// Drops from the joined line's results what already went out with the held fragment, and
    /// the held verse too unless this fragment made it sure. `linked` says an "and" joined the
    /// two, and `open` that the hold goes on.
    fn drop_sent(
        &mut self,
        held: &VerseRef,
        mut sent: AlreadySent<'_>,
        said: Said<'_>,
        (linked, open): (bool, bool),
        results: &mut Vec<Detection>,
    ) {
        // The newest sure verse wins: a held one is dropped when this fragment names another,
        // unless an "and" joined them.
        let newer = !linked
            && results.iter().any(|found| {
                let new = &found.verse_ref;
                let other = (new.book_number, new.chapter) != (held.book_number, held.chapter);
                !sent.has(found) && other && found.confidence > GUESS
            });
        // A refusal that closes the hold is no reason to send the verse it refused, and a verse
        // put off is no repeat when it is said again.
        let refused =
            parser::ends_on_refusal(said.tokens) || parser::puts_off(said.tokens).is_some();
        if refused {
            self.recent_detections.retain(|recent| *recent != *held);
            self.anchor = None;
            self.carry.forget_open();
        }
        let waits = open || refused || newer;
        results.retain(|found| {
            !sent.has(found) && (found.verse_ref != *held || !waits && found.confidence > GUESS)
        });
    }

    /// The held fragment goes in front of the next one, so it is read as one line would be:
    /// "John 3:16, I mean" / "3:17", "John 3:16," / "no, not 3:16, 3:17", "Romans 8:28," /
    /// "we are not reading it". That read alone decides the held verse.
    /// Returns the line and where the held verse starts on it.
    fn joined_with(held: &HeldVerse, text: &str) -> (String, usize) {
        let before = held.before.trim();
        let line = format!("{before} {}{} {text}", held.line, held.later);
        (line, before.len() + 1)
    }

    /// "Romans 12 1, 2" / "Corinthians 5 17" or "John 1 9": the 2 may be the next book's, which
    /// the pending ordinal decides when that fragment is read alone, so it is not joined.
    fn opens_next_book(&self, held: &HeldVerse, text: &str) -> bool {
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
    fn still_open(mut held: HeldVerse, tokens: &[Token<'_>], text: &str) -> Option<HeldVerse> {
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
    fn hold_trailing(
        &mut self,
        said: Said<'_>,
        held: Option<&HeldVerse>,
        results: &mut [Detection],
    ) -> Option<HeldVerse> {
        let Said {
            text,
            tokens,
            shift,
            now,
        } = said;
        let after_fix = parser::fix_number(tokens).is_some()
            && held.is_some_and(|held| parser::ends_on_correction(&held.tail));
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
        let again = held.is_some_and(|held| held.verse.verse_ref == last.verse_ref)
            && !text.contains(&last.transcript_snippet);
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
        self.take_back(results, start..results.len());
        if taken {
            self.anchor = None;
        }
        only_cards(&mut results[first..]);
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
