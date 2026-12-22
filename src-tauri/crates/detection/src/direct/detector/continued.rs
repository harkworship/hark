//! References that lean on the book or chapter before them: "verse 17", "the next verse".

use std::time::Instant;

use super::cues::{song_talk, VERSE_DETERMINERS};
use super::whole_chapters::SURE_CHAPTER;
use super::{detection, reference, Anchor, Book, DirectDetector, Gap, Phase, GUESS};
use crate::direct::parser::{self, Address, Also, Kind, Token};
use crate::direct::past_talk::points_back;
use crate::direct::verse_limits::verse_limit;
use crate::types::Detection;

/// How far past the last verse a bare "verse N" can jump and still queue.
const MAX_STEP: i32 = 5;

pub(super) const PREVIOUS_VERSE_PHRASES: &[&str] = &[
    "previous verse",
    "last verse",
    "that verse again",
    "go back to that verse",
    "back to that verse",
    "the same verse",
    "repeat that verse",
];

/// Ways to say the verse after the one just read. Closed: "next", "following" and "after".
pub(super) const NEXT_VERSE_PHRASES: &[&str] = &[
    "next verse",
    "following verse",
    "verse after that",
    "verse after it",
    "verse that follows",
];

impl DirectDetector {
    pub(super) fn continue_reference(
        &mut self,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(anchor) = self.anchor else {
            return false;
        };
        let tokens = &tokens[..tokens
            .iter()
            .position(|token| token.kind == Kind::Stop)
            .map_or(tokens.len(), |stop| stop + 1)];
        // "verse 5 of Romans 8" or "verse 5 of the next chapter" is about
        // somewhere else, not the chapter we're in.
        if tokens
            .windows(2)
            .any(|pair| pair[0].is_number() && pair[1].is_word("of"))
        {
            return false;
        }
        let mut bare = false;
        // "to verse 4" after a verse widens it to a range. Read as a marker it
        // would queue verse 4 alone, so it never gets that far.
        let ranging =
            matches!(anchor.phase, Phase::Confirmed(_)) && parser::range_lead(tokens).is_some();
        if ranging && (0..tokens.len()).any(|index| song_talk(tokens, index)) {
            return false;
        }
        let marker = tokens
            .iter()
            .take(10)
            .position(|token| parser::chapter_word(token) || parser::verse_word(token))
            .filter(|_| !ranging);
        let address = if let Some(index) = marker {
            if (0..tokens.len()).any(|index| song_talk(tokens, index))
                || parser::verse_talk(&tokens[index..])
            {
                return false;
            }
            let after_marker = &tokens[index..];
            if parser::verse_word(&after_marker[0])
                && after_marker[1..]
                    .iter()
                    .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop))
                && !tokens[0].is_number()
                && !index
                    .checked_sub(1)
                    .is_some_and(|before| tokens[before].is_any(VERSE_DETERMINERS))
            {
                if let Some(chapter) = anchor.phase.chapter() {
                    self.remember(anchor.book, Phase::VerseValue(chapter), now);
                    return true;
                }
            }
            // After "verse" the leading number is the verse, as in "John 3 verse" / "16 and
            // verse 18"; before a chapter it may be the chapter.
            let leads = tokens[0].is_number() && !matches!(anchor.phase, Phase::Confirmed(_));
            if leads && matches!(anchor.phase, Phase::VerseValue(_)) {
                parser::bare_verse(tokens, true)
            } else {
                let start = if leads { 0 } else { index };
                parser::parse_tail(&tokens[start..], anchor.book.number == 19)
            }
        } else {
            match anchor.phase {
                Phase::Book => parser::parse_tail(tokens, anchor.book.number == 19)
                    .filter(|address| !matches!(address, Address::Chapter { at_end: false, .. })),
                Phase::Chapter(_) => {
                    bare = true;
                    // "Romans 8" then "28 and we know that" runs on after the verse.
                    parser::bare_verse(tokens, false).or_else(|| {
                        tokens
                            .get(1)
                            .is_some_and(|next| next.is_word("and"))
                            .then(|| parser::bare_verse(tokens, true))
                            .flatten()
                    })
                }
                Phase::VerseValue(_) => parser::bare_verse(tokens, true),
                Phase::Confirmed(chapter) => {
                    return self.fix_verse(&anchor, chapter, tokens, text, now, results)
                        || self.extend_range(anchor.book, chapter, tokens, text, now, results)
                        || self.add_verse(&anchor, chapter, tokens, text, now, results);
                }
            }
        };
        let full = matches!(
            address,
            Some(Address::Verse {
                chapter: Some(_),
                ..
            })
        );
        if (anchor.loose || anchor.strict) && !full
            || anchor.strict && !tokens.first().is_some_and(parser::chapter_word)
        {
            return false;
        }
        let drifted = matches!(address, Some(Address::Verse { chapter: None, first, .. })
            if self.drifted_from(&anchor, first));
        let before = results.len();
        // "please turn to Isaiah" then "chapter 55" is said in full, but a
        // bare "55" could still be anything.
        let show_chapter = anchor.called && anchor.phase == Phase::Book && marker.is_some();
        // "we read Romans" then "8:28 last week" reads as the whole sentence does.
        let back = points_back(self.carry.before(), text, true);
        let offer = show_chapter.then_some(if back { GUESS } else { SURE_CHAPTER });
        let accepted = address
            .is_some_and(|address| self.accept(anchor.book, address, text, now, offer, results));
        let counted =
            marker.is_none() && anchor.phase == Phase::Book && parser::counts_plural(tokens);
        if bare || anchor.loose || drifted || counted || back {
            // A lone number after "John 3" is probably a verse, but it could
            // be anything, so it shows as a card and doesn't queue. So does
            // "3:16" after a bare "John", which could be a time.
            for found in &mut results[before..] {
                found.confidence = found.confidence.min(GUESS);
            }
        }
        accepted
    }

    /// A bare "verse N" after talk that named no reference only queues as a
    /// small step on from the last verse read. Anything else is a card.
    fn drifted_from(&self, anchor: &Anchor, number: i32) -> bool {
        match anchor.gap {
            Gap::Clear => return false,
            Gap::Stood => return true,
            Gap::Talk => {}
        }
        let Phase::Confirmed(chapter) = anchor.phase else {
            return matches!(anchor.phase, Phase::Chapter(_));
        };
        let last = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == anchor.book.number && verse.chapter == chapter)
            .map(|verse| verse.verse_end.unwrap_or(verse.verse_start));
        !last.is_some_and(|last| number > last && number <= last + MAX_STEP)
    }

    /// What was said before `start`, with the open sentence of the fragments before it.
    pub(super) fn sentence_before(&self, text: &str, start: usize) -> String {
        parser::with_carry(&text[..start], self.carry.before()).into_owned()
    }

    /// "John 3:16", then "sorry" and "3:17" in later fragments: the number
    /// replaces the verse. The first one is already out, so this shows as a
    /// card, unless the fix ends on its number.
    fn fix_verse(
        &mut self,
        anchor: &Anchor,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let marker = parser::after_correction(tokens);
        let rest = match marker {
            Some([]) => {
                if let Some(held) = self.anchor.as_mut() {
                    held.fixing = true;
                }
                return true;
            }
            Some(rest) => rest,
            None if anchor.fixing => parser::skip_its(tokens),
            None => tokens,
        };
        // "Not 3:16, 3:18" and "no be 3:16, na 3:18" turn the verse just read down and say the
        // right one. A refusal with nothing after it sends nothing.
        let last = self
            .recent_detections
            .front()
            .filter(|v| v.book_number == anchor.book.number);
        let refused = last.and_then(|verse| {
            parser::after_refusal(rest, anchor.book.number == 19, (chapter, verse.verse_start))
        });
        if marker.is_none() && !anchor.fixing && refused.is_none() {
            return false;
        }
        let rest = refused.unwrap_or(rest);
        if refused.is_some() && rest.is_empty() {
            return true;
        }
        // "sorry, it's 11 30 already" says the time, not a verse.
        if parser::reads_as_time(rest, parser::says_its(tokens), Some(chapter)) {
            return true;
        }
        let address = match parser::parse_address(rest, anchor.book.number == 19) {
            Some(address @ Address::Verse { .. }) => Some(address),
            _ => parser::bare_verse(rest, false),
        };
        let Some(Address::Verse {
            chapter: said,
            first,
            end,
            ..
        }) = address
        else {
            return false;
        };
        // A bare pair after "it's" is a time, as in one fragment.
        if parser::says_its(tokens)
            && said.is_some_and(|said| said != chapter)
            && parser::bare_pair(rest)
        {
            return true;
        }
        let chapter = Some(said.unwrap_or(chapter));
        let address = Address::Verse {
            chapter,
            first,
            end,
            also: Also::NONE,
        };
        let before = results.len();
        let accepted = self.accept(anchor.book, address, text, now, None, results);
        // A fix that ends on its number ("no, I mean 4 32") is a plain call, as
        // it is for hymns. "No, 17 people came" goes on after it, so it is a card, and so
        // is a fix to a verse turned down ("We won't read Romans 8:28," / "sorry, 8:29").
        let last = rest.iter().rev().find(|token| !parser::pause(token));
        let plain = (marker.is_some() || refused.is_some())
            && last.is_some_and(Token::is_number)
            && !anchor.back;
        for found in results[before..].iter_mut().filter(|_| !plain) {
            found.confidence = found.confidence.min(GUESS);
        }
        accepted
    }

    /// "John 3:16" then "and 17" in the next fragment is the next verse. It
    /// shows as a card, since "and 17 people" could follow.
    fn add_verse(
        &mut self,
        anchor: &Anchor,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let [word, rest @ ..] = tokens else {
            return false;
        };
        let Some(last) = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == anchor.book.number && verse.chapter == chapter)
            .map(|verse| verse.verse_end.unwrap_or(verse.verse_start))
        else {
            return false;
        };
        if !word.is_word("and") || anchor.gap != Gap::Clear {
            return false;
        }
        let Some(Address::Verse {
            first, end: None, ..
        }) = parser::bare_verse(rest, false)
            .filter(|address| !matches!(address, Address::Verse { also, .. } if !also.is_empty()))
        else {
            return false;
        };
        if first <= last || first > last + 10 {
            return false;
        }
        let address = Address::Verse {
            chapter: Some(chapter),
            first,
            end: None,
            also: Also::NONE,
        };
        let before = results.len();
        let accepted = self.accept(anchor.book, address, text, now, None, results);
        for found in &mut results[before..] {
            found.confidence = found.confidence.min(GUESS);
        }
        accepted
    }

    /// "Romans 8:28" then "through 30" widens the last verse to a range. It
    /// shows as a card, since the first verse may already be on screen.
    fn extend_range(
        &mut self,
        book: Book,
        chapter: i32,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(last) = self
            .recent_detections
            .front()
            .filter(|verse| verse.book_number == book.number && verse.chapter == chapter)
        else {
            return false;
        };
        let first = last.verse_start;
        let Some((skip, said_verse)) = parser::range_lead(tokens) else {
            return false;
        };
        // After "verse" the number is plain talk's to lose, so it may run on.
        let Some(Address::Verse {
            first: end,
            end: None,
            also: Also::NONE,
            ..
        }) = parser::bare_verse(&tokens[skip..], said_verse)
        else {
            return false;
        };
        let limit = verse_limit(book.number, chapter).unwrap_or(0);
        if end <= last.verse_end.unwrap_or(first) || end > limit {
            return false;
        }
        let verse = reference(book, chapter, first, Some(end));
        self.remember(book, Phase::Confirmed(chapter), now);
        self.recent_detections.push_front(verse.clone());
        self.recent_detections.truncate(5);
        results.push(detection(verse, GUESS, text.to_owned(), false));
        true
    }
}
