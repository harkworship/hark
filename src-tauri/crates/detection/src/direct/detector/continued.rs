//! References that lean on the book or chapter before them: "verse 17", "the next verse".

use super::cues::{song_talk, VERSE_DETERMINERS};
use super::whole_chapters::SURE_CHAPTER;
use super::{
    detection, from_memory, only_cards, reference, Anchor, Book, DirectDetector, Gap, Line, Phase,
    GUESS,
};
use crate::direct::parser::{self, Address, Also, Kind, Token};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::find_ascii_ci_word;
use crate::direct::verse_limits::verse_limit;
use crate::types::{Detection, VerseRef};

/// How far past the last verse a bare "verse N" can jump and still queue.
const MAX_STEP: i32 = 5;

const PREVIOUS_VERSE_PHRASES: &[&str] = &[
    "previous verse",
    "last verse",
    "that verse again",
    "go back to that verse",
    "back to that verse",
    "the same verse",
    "repeat that verse",
];

/// Ways to say the verse after the one just read. Closed: "next", "following" and "after".
const NEXT_VERSE_PHRASES: &[&str] = &[
    "next verse",
    "following verse",
    "verse after that",
    "verse after it",
    "verse that follows",
];

impl DirectDetector {
    /// Reads numbers that lean on the book or chapter said before them.
    pub(super) fn continue_reference(
        &mut self,
        line: Line<'_>,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Some(anchor) = self.anchor else {
            return false;
        };
        let stop = line
            .tokens
            .iter()
            .position(|token| token.kind == Kind::Stop);
        let whole = line.tokens;
        let tokens = &whole[..stop.map_or(whole.len(), |stop| stop + 1)];
        let line = Line { tokens, ..line };
        // "verse 5 of Romans 8" or "verse 5 of the next chapter" is about
        // somewhere else, not the chapter we're in.
        if tokens
            .windows(2)
            .any(|pair| pair[0].is_number() && pair[1].is_word("of"))
        {
            return false;
        }
        let sung = || (0..tokens.len()).any(|index| song_talk(tokens, index));
        // "to verse 4" after a verse widens it to a range. Read as a marker it
        // would queue verse 4 alone, so it never gets that far.
        let ranging =
            matches!(anchor.phase, Phase::Confirmed(_)) && parser::range_lead(tokens).is_some();
        if ranging && sung() {
            return false;
        }
        let marker = tokens
            .iter()
            .take(10)
            .position(|token| parser::chapter_word(token) || parser::verse_word(token))
            .filter(|_| !ranging);
        let address = if let Some(index) = marker {
            if sung() || parser::verse_talk(&tokens[index..]) {
                return false;
            }
            if let Some(chapter) = anchor.phase.chapter().filter(|_| asks_verse(tokens, index)) {
                self.remember(anchor.book, Phase::VerseValue(chapter), line.now);
                if let Some(asked) = &mut self.anchor {
                    asked.sent = anchor.sent;
                }
                return true;
            }
            // "Chapter 6. Verse 33.": the chapter's verse may come after the full stop.
            marked_address(&anchor, whole, index)
                .filter(|address| matches!(address, Address::Verse { .. }))
                .or_else(|| marked_address(&anchor, tokens, index))
        } else if let Phase::Confirmed(chapter) = anchor.phase {
            return self.fix_verse(&anchor, chapter, line, results)
                || self.extend_range(anchor.book, chapter, line, results)
                || self.add_verse(&anchor, chapter, line, results);
        } else {
            unmarked_address(&anchor, tokens)
        };
        if !anchor.takes(address, tokens) {
            return false;
        }
        let Some(address) = address else {
            return false;
        };
        let drifted = matches!(address, Address::Verse { chapter: None, first, .. }
            if self.drifted_from(&anchor, first));
        let before = results.len();
        let opening = anchor.phase == Phase::Book;
        // "please turn to Isaiah" then "chapter 55" is said in full, but a
        // bare "55" could still be anything.
        let show_chapter = anchor.called && opening && marker.is_some();
        // "we read Romans" then "8:28 last week" reads as the whole sentence does.
        let back = points_back(self.carry.before(), line.text, true);
        let offer = show_chapter.then_some(if back { GUESS } else { SURE_CHAPTER });
        let accepted = self.accept(anchor.book, address, line.heard(), offer, results);
        // A lone number after "John 3" is probably a verse, but it could
        // be anything, so it shows as a card and doesn't queue. So does
        // "3:16" after a bare "John", which could be a time.
        let bare = marker.is_none() && matches!(anchor.phase, Phase::Chapter(_));
        let counted = marker.is_none() && opening && parser::counts_plural(tokens);
        // "The second verse", said after a verse was read, may be a hymn's.
        let in_order = matches!(anchor.phase, Phase::Confirmed(_))
            && marker.is_some_and(|at| {
                parser::verse_word(&tokens[at])
                    && !line.text[tokens[at].start..].starts_with(['v', 'V'])
            });
        if bare || anchor.loose || drifted || counted || back || in_order {
            only_cards(&mut results[before..]);
        }
        if anchor.sent && matches!(address, Address::Verse { chapter: None, .. }) {
            from_memory(&mut results[before..]);
        }
        accepted
    }

    /// "That verse again" and "now the next verse" with no name or number, after a verse was
    /// read. Either is a card.
    pub(super) fn repeat_or_step(&mut self, line: Line<'_>) -> Option<Detection> {
        self.anchor
            .filter(|anchor| matches!(anchor.phase, Phase::Confirmed(_)))?;
        let read = self.recent_detections.front()?;
        let says = |phrases: &[&str]| {
            phrases
                .iter()
                .any(|phrase| find_ascii_ci_word(line.text, phrase).is_some())
        };
        let card = |verse| {
            let mut card = detection(verse, GUESS, line.text.to_owned(), false);
            card.from_memory = true;
            Some(card)
        };
        if says(PREVIOUS_VERSE_PHRASES) {
            return card(read.clone());
        }
        // "Romans 12:1", then "now the next verse": the one after it.
        let next = read.verse_end.unwrap_or(read.verse_start) + 1;
        let stepped = !line.tokens.iter().any(Token::is_number)
            && says(NEXT_VERSE_PHRASES)
            && verse_limit(read.book_number, read.chapter).is_some_and(|top| next <= top);
        if !stepped {
            return None;
        }
        let verse = VerseRef {
            verse_start: next,
            verse_end: None,
            ..read.clone()
        };
        self.remember_verse(verse.clone());
        card(verse)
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
        line: Line<'_>,
        results: &mut Vec<Detection>,
    ) -> bool {
        let tokens = line.tokens;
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
        let accepted = self.accept(anchor.book, address, line.heard(), None, results);
        // A fix that ends on its number ("no, I mean 4 32") is a plain call, as
        // it is for hymns. "No, 17 people came" goes on after it, so it is a card, and so
        // is a fix to a verse turned down ("We won't read Romans 8:28," / "sorry, 8:29").
        let last = rest.iter().rev().find(|token| !parser::pause(token));
        let plain = (marker.is_some() || refused.is_some())
            && last.is_some_and(Token::is_number)
            && !anchor.back;
        if !plain {
            only_cards(&mut results[before..]);
        }
        if said.is_none() {
            from_memory(&mut results[before..]);
        }
        accepted
    }

    /// "John 3:16" then "and 17" in the next fragment is the next verse. It
    /// shows as a card, since "and 17 people" could follow.
    fn add_verse(
        &mut self,
        anchor: &Anchor,
        chapter: i32,
        line: Line<'_>,
        results: &mut Vec<Detection>,
    ) -> bool {
        let [word, rest @ ..] = line.tokens else {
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
        let address = Address::one_verse(chapter, first);
        let before = results.len();
        let accepted = self.accept(anchor.book, address, line.heard(), None, results);
        only_cards(&mut results[before..]);
        from_memory(&mut results[before..]);
        accepted
    }

    /// "Romans 8:28" then "through 30" widens the last verse to a range. It
    /// shows as a card, since the first verse may already be on screen.
    fn extend_range(
        &mut self,
        book: Book,
        chapter: i32,
        line: Line<'_>,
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
        let Some((skip, said_verse)) = parser::range_lead(line.tokens) else {
            return false;
        };
        // After "verse" the number is plain talk's to lose, so it may run on.
        let Some(Address::Verse {
            first: end,
            end: None,
            also: Also::NONE,
            ..
        }) = parser::bare_verse(&line.tokens[skip..], said_verse)
        else {
            return false;
        };
        let limit = verse_limit(book.number, chapter).unwrap_or(0);
        if end <= last.verse_end.unwrap_or(first) || end > limit {
            return false;
        }
        let before = results.len();
        let verse = reference(book, chapter, first, Some(end));
        self.remember(book, Phase::Confirmed(chapter), line.now);
        self.remember_verse(verse.clone());
        results.push(detection(verse, GUESS, line.text.to_owned(), false));
        from_memory(&mut results[before..]);
        true
    }
}

impl Anchor {
    /// Whether what was said is enough to go on from this book. One said in passing takes
    /// only a full chapter and verse, and one said with no numbers only "Chapter 18, verse 4."
    fn takes(&self, address: Option<Address>, tokens: &[Token<'_>]) -> bool {
        let full = matches!(
            address,
            Some(Address::Verse {
                chapter: Some(_),
                ..
            })
        );
        (full || !self.loose && !self.strict)
            && (!self.strict || tokens.first().is_some_and(parser::chapter_word))
    }
}

/// "John 3" then "verse": the number is still to come. "This verse" and "16 and verse" are not
/// that.
fn asks_verse(tokens: &[Token<'_>], marker: usize) -> bool {
    let determined = marker
        .checked_sub(1)
        .is_some_and(|before| tokens[before].is_any(VERSE_DETERMINERS));
    parser::verse_word(&tokens[marker])
        && tokens[marker + 1..]
            .iter()
            .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop))
        && !tokens[0].is_number()
        && !determined
}

/// The numbers round a "chapter" or "verse" at `marker`.
fn marked_address(anchor: &Anchor, tokens: &[Token<'_>], marker: usize) -> Option<Address> {
    // After "verse" the leading number is the verse, as in "John 3 verse" / "16 and
    // verse 18"; before a chapter it may be the chapter.
    let leads = tokens[0].is_number() && !matches!(anchor.phase, Phase::Confirmed(_));
    if leads && matches!(anchor.phase, Phase::VerseValue(_)) {
        return parser::bare_verse(tokens, true);
    }
    let start = if leads { 0 } else { marker };
    parser::parse_tail(&tokens[start..], anchor.book.number == 19)
}

/// Numbers with no "chapter" or "verse", read as what the anchor waits for.
fn unmarked_address(anchor: &Anchor, tokens: &[Token<'_>]) -> Option<Address> {
    match anchor.phase {
        Phase::Book => parser::parse_tail(tokens, anchor.book.number == 19)
            .filter(|address| !matches!(address, Address::Chapter { at_end: false, .. })),
        Phase::Chapter(_) => parser::bare_verse(tokens, false).or_else(|| {
            // "Romans 8" then "28 and we know that" runs on after the verse.
            let runs_on = tokens.get(1).is_some_and(|next| next.is_word("and"));
            runs_on.then(|| parser::bare_verse(tokens, true)).flatten()
        }),
        Phase::VerseValue(_) | Phase::Confirmed(_) => parser::bare_verse(tokens, true),
    }
}
