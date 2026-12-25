//! References that name their book.

use std::time::Instant;

use super::between_names::{
    corrects, ends_instead, pidgin_na, refusal_lead, refusal_stands, said_on,
};
use super::cues::scripture_cue;
use super::epistles::{family_match, is_johns_letter_word, letter_word, trailing_unnumbered};
use super::formal_names::{ordinal_of, trailing_number};
use super::mention::Mention;
use super::{only_cards, Book, DirectDetector, HeldOrdinal, Joins, Line, Phase, ORDINAL_TIMEOUT};
use crate::direct::automaton::BookMatch;
use crate::direct::books::BOOKS;
use crate::direct::fuzzy;
use crate::direct::parser::{self, Address, Between, Kind, Token};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::{token_span, wordless};
use crate::types::Detection;

pub(super) const CONFIDENCE_FUZZY_D1: f64 = 0.92;

/// The name read before the one at hand, and what it left in the results.
struct Earlier<'a> {
    name: Option<&'a BookMatch>,
    /// Where its references start in the results.
    start: usize,
    /// It was a book turned down ("not John but Romans 3:18").
    refused: bool,
}

impl Earlier<'_> {
    /// Whether the call for the name before `found` is a call for `found` too: the same book
    /// said again, as a fix or with nothing between them.
    fn calls_for(&self, found: &BookMatch, fixed: bool, text: &str) -> bool {
        self.name.is_some_and(|prev| {
            prev.book_number == found.book_number
                && scripture_cue(&text[..prev.start])
                && (fixed || wordless(&text[prev.end..found.start]))
        })
    }
}

impl DirectDetector {
    /// Reads each book mention with the words up to the next one. A second
    /// reference after "sorry" or "I mean" replaces the one before it.
    /// `carried` says the last fragment ended on a reading cue.
    pub(super) fn named_references(
        &mut self,
        line: Line<'_>,
        matches: &[BookMatch],
        carried: bool,
        results: &mut Vec<Detection>,
    ) -> bool {
        let Line { text, tokens, .. } = line;
        let mut accepted = false;
        let mut earlier = Earlier {
            name: None,
            start: results.len(),
            refused: false,
        };
        // "Turn to John 3:16, Romans 8:28 instead": the last name replaces the ones before it.
        let instead = ends_instead(tokens);
        for (index, found) in matches.iter().enumerate() {
            // Pidgin "na" is "it is", not Nahum: "no be 3:16, na 3:18".
            if pidgin_na(text, found) {
                continue;
            }
            let next = matches[index + 1..]
                .iter()
                .find(|next| !pidgin_na(text, next));
            let until = next.map_or(text.len(), |next| next.start);
            // Before the first name, what the carried book read is what the name may fix:
            // "Romans" / "8:28, no, Romans 8:38".
            let number = tokens
                .iter()
                .rfind(|token| token.is_number() && token.end <= found.start);
            let carried_number = number.filter(|_| earlier.start > 0);
            let from = earlier
                .name
                .map(|prev| prev.end)
                .or(carried_number.map(|number| number.end));
            let fixed = std::mem::take(&mut earlier.refused)
                || instead && earlier.name.is_some()
                || from.is_some_and(|end| corrects(tokens, end, found.start));
            if fixed && earlier.name.is_none() {
                earlier.start = 0;
            }
            let before = &text[..found.start];
            // A cue ending the last fragment calls for a book that opens this one. "The book
            // of Psalms," then "Psalm 23": the book was called, so its chapter is too.
            let called = index == 0
                && (carried && wordless(before) || self.was_called_for(found.book_number));
            let cue = called || scripture_cue(before) || earlier.calls_for(found, fixed, text);
            let start = results.len();
            self.forget_put_off(
                results,
                earlier.start.min(start),
                tokens,
                (earlier.name, found),
            );
            // A whole chapter this name reads waits outside `results`, so turning the name
            // down puts back the chapter that waited before it.
            let chapter_before = self.pending_chapter.clone();
            let taken = self.named_reference(line, found, until, cue, results);
            if !taken {
                self.forget_named_book(found, text);
            }
            accepted |= taken;
            // "Turn to John 3:16, no, not John, Romans 3:18": a book turned down takes the item
            // before it along, which the reference after it replaces. Said with its own number
            // ("no, not John 3:16 but John 3:18") it is turned down just the same. With nothing
            // to replace it, the item before is a card at most. A bare "not" before the very
            // verse said already turns it down too ("not John 3:16, Romans 5:8"), while one
            // before another verse only sets that one aside ("John 3:16, not John 3:17").
            let refusal = number.map_or(0, |number| {
                refusal_lead(token_span(tokens, number.end, found.start))
            });
            if refusal > 0
                && start > earlier.start
                && (!taken
                    || refusal == 2
                    || self.read_again(found, &results[earlier.start..start]))
            {
                self.turn_down(results, (earlier.start, start), taken);
                self.pending_chapter = chapter_before;
                // What it was turned down for comes right after it, in the same breath.
                if next.is_some_and(|next| said_on(token_span(tokens, found.end, next.start))) {
                    earlier.refused = true;
                    earlier.name = Some(found);
                }
                continue;
            }
            let replaced = fixed && results.len() > start;
            if replaced {
                self.take_back(results, earlier.start..start);
            } else if fixed {
                // "John 3 16, sorry, Romans" has not said what replaces it yet.
                only_cards(&mut results[earlier.start..start]);
            } else {
                self.weigh_second(line, (&earlier, found), start, chapter_before, results);
            }
            if !replaced {
                earlier.start = start;
            }
            earlier.name = Some(found);
        }
        accepted
    }

    /// "John 3 16, um, John 3 17": nothing says why a second reference follows, so the
    /// first is only a card. A whole chapter read only waits, so it can be set aside too.
    fn weigh_second(
        &mut self,
        line: Line<'_>,
        (earlier, found): (&Earlier<'_>, &BookMatch),
        start: usize,
        chapter_before: Option<(Detection, Instant)>,
        results: &mut Vec<Detection>,
    ) {
        let Some(prev) = earlier.name.filter(|_| earlier.start < start) else {
            return;
        };
        let read = results.len() > start;
        if !read && self.pending_chapter == chapter_before {
            return;
        }
        match parser::unexplained_gap(line.tokens, prev.end, found.start) {
            // "Turn to John 3:16, not John 3:17": the second was set aside.
            Some(Between::Refused)
                if refusal_stands(
                    (line.text, &self.sentence_before(line.text, prev.start)),
                    line.tokens,
                    found.end,
                ) =>
            {
                self.take_back(results, start..results.len());
                self.pending_chapter = chapter_before;
                self.anchor = None;
            }
            Some(Between::Hedged) if read => only_cards(&mut results[earlier.start..]),
            Some(_) if read => only_cards(&mut results[earlier.start..start]),
            _ => {}
        }
    }

    /// "Our text is First", with "Corinthians" still to come.
    pub(super) fn hold_ordinal(&mut self, Line { text, tokens, now }: Line<'_>, held: bool) {
        let Some(token) = tokens
            .iter()
            .rev()
            .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
        else {
            return;
        };
        let before = text[..token.start].trim_end();
        if let Some(number) = parser::ordinal(&text[token.start..token.end]) {
            if before.is_empty()
                || scripture_cue(before)
                || (held
                    && (before.eq_ignore_ascii_case("actually make it")
                        || before.eq_ignore_ascii_case("i mean")))
            {
                self.hold_number(number, now, Joins::Any);
            }
        }
        // "the first epistle of" then "John 1:9", or "1ˢᵗ" then "John 1:9".
        let end = tokens
            .iter()
            .rposition(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
        if let Some((number, joins)) = end.and_then(|end| trailing_number(tokens, end + 1, text)) {
            self.hold_number(number, now, joins);
        } else if end.is_some_and(|end| trailing_unnumbered(tokens, end + 1)) {
            // 0 holds "the letter of" with no number: it can't be the Gospel.
            self.hold_number(0, now, Joins::Letter);
        }
    }

    pub(super) fn hold_number(&mut self, number: i32, at: Instant, joins: Joins) {
        self.pending_ordinal = Some(HeldOrdinal { number, at, joins });
    }

    /// "in the Gospel of John chapter 3" then "and in his first letter chapter
    /// 4 verse 8": the chapter is in an epistle, not the Gospel. A letter with
    /// no number could be any of three, so the Gospel stops being the anchor.
    /// "In this letter, verse 4" after 1 Corinthians still means that letter.
    pub(super) fn letter_continues_john(&mut self, tokens: &[Token<'_>]) {
        let Some(anchor) = self.anchor.as_mut() else {
            return;
        };
        let Some(at) = tokens.iter().position(letter_word) else {
            return;
        };
        let ordinal = at
            .checked_sub(1)
            .and_then(|before| ordinal_of(&tokens[before]));
        let epistle = ordinal
            .filter(|number| (1..=3).contains(number))
            .and_then(|number| BOOKS.iter().find(|book| book.number == 61 + number));
        // "Paul in his first letter" or "my first letter" is not John's letter.
        let first = at.saturating_sub(4);
        let owner = tokens[first..at.saturating_sub(usize::from(ordinal.is_some()))]
            .iter()
            .any(|token| !is_johns_letter_word(token));
        if owner && anchor.book.number == 43 {
            self.anchor = None;
            return;
        }
        match epistle {
            Some(info) if anchor.book.number == 43 => {
                anchor.book = Book {
                    number: info.number,
                    name: info.name,
                    edits: 0,
                };
            }
            // "his first letter" after Romans is another book's letter.
            Some(_) => self.anchor = None,
            None if anchor.book.number == 43 => self.anchor = None,
            None => {}
        }
    }

    /// Reads `found` with the words up to `until`, where the next name starts. `cue` says the
    /// name was called for. Returns whether it was taken as a reference.
    fn named_reference(
        &mut self,
        line: Line<'_>,
        found: &BookMatch,
        until: usize,
        cue: bool,
        results: &mut Vec<Detection>,
    ) -> bool {
        let now = line.now;
        // "Turn to Luke 15," then "I mean Luke 16.": the fix names the chapter that replaces it.
        let fixes = self.anchor.is_some_and(|anchor| {
            anchor.book.number == found.book_number && matches!(anchor.phase, Phase::Chapter(_))
        }) && corrects(line.tokens, 0, found.start);
        let mention = Mention::new(line, found, until, cue || fixes);
        let book = mention.book;
        if mention.is_person() {
            if mention.is_titled_sentence() {
                self.remember_name(book, now);
            }
            return false;
        }
        if mention.is_talk(self.song_talk_before(mention.words_before.len(), now)) {
            return false;
        }
        let Some((address, doubt)) = mention.address() else {
            self.remember_name(book, now);
            return false;
        };
        let split = mention.split_run(address);
        let address = split.unwrap_or(address);
        if self.is_too_thin(&mention, address, now) {
            return false;
        }
        let before = parser::with_carry(mention.before, self.carry.before());
        let looking_back = points_back(&before, mention.after(), true);
        let card = looking_back || split.is_some() || mention.is_card(address, &before);
        // A fix said after it that can't be read: neither is sure.
        let guess = card || doubt;
        let address = mention.without_counted_talk(address, &before);
        let called = self.was_called_for(book.number);
        let offer = mention.chapter_offer(address, &before, (guess, called));
        let start = results.len();
        let accepted = self.accept(book, address, mention.heard(), offer, results);
        if let Some(anchor) = &mut self.anchor {
            anchor.called |= mention.calls_book(address);
            // "last week we read from Romans" then "8:28": the numbers can only be a card.
            anchor.loose |= looking_back && address == Address::Book && accepted;
            anchor.back = looking_back;
        }
        if guess {
            only_cards(&mut results[start..]);
        }
        // "Romans 8:28, um, verse 38": the first stays the card it is, and the verse said after
        // the pause is the one asked for, as it is when the fragments come apart.
        if doubt && !card {
            let chapter = results.get(start).map(|found| found.verse_ref.chapter);
            let verse = parser::verse_after_pause(mention.tail, mention.in_psalms());
            if let Some((chapter, verse)) = chapter.zip(verse) {
                let address = Address::one_verse(chapter, verse);
                self.accept(book, address, mention.heard(), None, results);
            }
        }
        accepted
    }

    /// A book said in a way the names list doesn't hold: "Corinthians 13:4" with its number in
    /// the fragment before, or a near miss like "Philipians 4:13".
    pub(super) fn loosely_named(
        &mut self,
        line: Line<'_>,
        ordinal: Option<i32>,
        results: &mut Vec<Detection>,
    ) -> bool {
        let book = self.anchor.map(|anchor| anchor.book.number);
        let Some(found) = family_match(line.tokens, ordinal, book)
            .or_else(|| fuzzy::find_book(line.text, line.tokens, book))
        else {
            return false;
        };
        if self.numbers_something_else(line, &found) {
            return false;
        }
        let cue = scripture_cue(&line.text[..found.start]);
        self.named_reference(line, &found, line.text.len(), cue, results)
    }

    /// Whether `found` is only the word "number", as in "Take your hymnals and turn to number 245".
    /// Said of a hymn, or before a number Numbers has no chapter for, it is not the book.
    fn numbers_something_else(&self, line: Line<'_>, found: &BookMatch) -> bool {
        const CHAPTERS: i32 = 36;
        let Line { text, tokens, now } = line;
        let at = tokens.partition_point(|token| token.start < found.start);
        let called_a_book = matches!(&tokens[..at], [.., book, of]
            if book.is_word("book") && of.is_word("of"));
        if !text[found.start..found.end].eq_ignore_ascii_case("number") || called_a_book {
            return false;
        }
        let too_high = tokens
            .get(at + 1)
            .is_some_and(|token| matches!(token.kind, Kind::Number(said) if said > CHAPTERS));
        too_high || self.song_talk_before(at, now)
    }

    /// Whether the book was called for by name, with its chapter still to come.
    fn was_called_for(&self, book: i32) -> bool {
        self.anchor.is_some_and(|anchor| {
            anchor.called && anchor.phase == Phase::Book && anchor.book.number == book
        })
    }

    /// Whether song talk came just before the name, in this fragment or the last few.
    fn song_talk_before(&self, name: usize, now: Instant) -> bool {
        self.song_talk_at
            .is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT)
            || self.first_song_talk.is_some_and(|first| first < name)
    }

    /// Whether a word or a man's name with nothing calling for it says too little to read.
    /// "John" on its own is kept for "3:16" in the next fragment.
    fn is_too_thin(&mut self, mention: &Mention<'_>, address: Address, now: Instant) -> bool {
        if mention.licensed || !mention.common {
            return false;
        }
        match address {
            Address::Book => {
                if mention.is_whole_line() {
                    self.remember(mention.book, Phase::Book, now);
                    if let Some(anchor) = &mut self.anchor {
                        anchor.loose = true;
                    }
                }
                true
            }
            Address::Verse { chapter: None, .. } => self.chapter_of(mention.book).is_none(),
            _ => false,
        }
    }
}
