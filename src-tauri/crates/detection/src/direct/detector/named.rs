//! References that name their book.

use std::time::Instant;

use super::between_names::{
    corrects, ends_instead, pidgin_na, refusal_lead, refusal_stands, said_on,
};
use super::cues::{reading_order, scripture_cue, WHOLE_CHAPTER};
use super::epistles::{
    is_johns_letter_word, letter_word, trailing_epistle, trailing_unnumbered, written_ordinal,
};
use super::person_names::{after_person_title, name_or_age, name_talk, GIVEN_NAMES, NAME_BOOKS};
use super::said_numbers::{
    has_colon_form, pair_said, plain_word_is_talk, short_lead, split_digits, verse_count,
    verse_said,
};
use super::whole_chapters::SURE_CHAPTER;
use super::{Book, DirectDetector, Phase, GUESS, ORDINAL_TIMEOUT};
use crate::direct::automaton::BookMatch;
use crate::direct::books::BOOKS;
use crate::direct::parser::{self, Address, Also, Between, Kind, Talk, Token};
use crate::direct::past_talk::points_back;
use crate::direct::sentences::{
    ends_on_phrase, floor_char_boundary, last_sentence, prefix_before, sentence_capital,
    token_span, wordless,
};
use crate::direct::verse_limits::verse_limit;
use crate::types::Detection;

pub(super) const CONFIDENCE_FUZZY_D1: f64 = 0.92;

impl DirectDetector {
    /// Reads each book mention with the words up to the next one. A second
    /// reference after "sorry" or "I mean" replaces the one before it.
    pub(super) fn named_references(
        &mut self,
        matches: &[BookMatch],
        tokens: &[Token<'_>],
        (text, carried): (&str, bool),
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let mut accepted = false;
        let mut past: Option<&BookMatch> = None;
        let mut past_start = results.len();
        // Whether the last name was a book turned down ("not John but Romans 3:18").
        let mut refused = false;
        // "Turn to John 3:16, Romans 8:28 instead": the last name replaces the ones before it.
        let instead = ends_instead(tokens);
        for (index, found) in matches.iter().enumerate() {
            // Pidgin "na" is "it is", not Nahum: "no be 3:16, na 3:18".
            if pidgin_na(text, found) {
                continue;
            }
            let until = matches[index + 1..]
                .iter()
                .find(|next| !pidgin_na(text, next))
                .map_or(text.len(), |next| next.start);
            // Before the first name, what the carried book read is what the name may fix:
            // "Romans" / "8:28, no, Romans 8:38".
            let last = tokens
                .iter()
                .rfind(|t| t.is_number() && t.end <= found.start);
            let from = past
                .map(|prev| prev.end)
                .or(last.filter(|_| past_start > 0).map(|t| t.end));
            let fixed = std::mem::take(&mut refused)
                || instead && past.is_some()
                || from.is_some_and(|end| corrects(tokens, end, found.start));
            past_start = if fixed && past.is_none() {
                0
            } else {
                past_start
            };
            // A cue ending the last fragment calls for a book that opens this one.
            let opens = index == 0 && carried && wordless(&text[..found.start]);
            // "the book of Psalms," then "Psalm 23": the book was called, so
            // the chapter that follows it is too.
            let called = index == 0
                && self.anchor.is_some_and(|anchor| {
                    anchor.called
                        && anchor.phase == Phase::Book
                        && anchor.book.number == found.book_number
                });
            let cue = opens
                || called
                || scripture_cue(&text[..found.start])
                || past.is_some_and(|prev| {
                    prev.book_number == found.book_number
                        && scripture_cue(&text[..prev.start])
                        && (fixed || wordless(&text[prev.end..found.start]))
                });
            let start = results.len();
            self.forget_put_off(results, past_start.min(start), tokens, (past, found));
            // A whole chapter this name reads waits outside `results`, so turning the name
            // down puts back the chapter that waited before it.
            let chapter_before = self.pending_chapter.clone();
            let taken = self.named_reference(found, tokens, until, text, cue, now, results);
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
            let lead = last.map_or(0, |n| refusal_lead(token_span(tokens, n.end, found.start)));
            let again = || taken && self.read_again(found, &results[past_start..start]);
            if lead > 0 && start > past_start && (!taken || lead == 2 || again()) {
                self.turn_down(results, (past_start, start), taken);
                self.pending_chapter = chapter_before;
                // What it was turned down for comes right after it, in the same breath.
                let next = matches[index + 1..]
                    .iter()
                    .find(|next| !pidgin_na(text, next));
                if next.is_some_and(|next| said_on(token_span(tokens, found.end, next.start))) {
                    (refused, past) = (true, Some(found));
                }
                continue;
            }
            past_start = if results.len() > start && fixed {
                for dropped in results.drain(past_start..start) {
                    self.recent_detections
                        .retain(|verse| *verse != dropped.verse_ref);
                }
                past_start
            } else if fixed {
                // "John 3 16, sorry, Romans" has not said what replaces it yet.
                for earlier in &mut results[past_start..start] {
                    earlier.confidence = earlier.confidence.min(GUESS);
                }
                start
            } else {
                // "John 3 16, um, John 3 17": nothing says why a second
                // reference follows, so the first is only a card.
                // A whole chapter read only waits, so it can be set aside too.
                let read = results.len() > start;
                let chapter_read = self.pending_chapter != chapter_before;
                if let Some(prev) = past.filter(|_| past_start < start && (read || chapter_read)) {
                    match parser::unexplained_gap(tokens, prev.end, found.start) {
                        // "Turn to John 3:16, not John 3:17": the second was set aside.
                        Some(Between::Refused)
                            if refusal_stands(
                                (text, &self.sentence_before(text, prev.start)),
                                tokens,
                                found.end,
                            ) =>
                        {
                            for dropped in results.drain(start..) {
                                self.recent_detections
                                    .retain(|verse| *verse != dropped.verse_ref);
                            }
                            self.pending_chapter = chapter_before;
                            self.anchor = None;
                        }
                        Some(between) if read => {
                            let hedged = between == Between::Hedged;
                            let upto = if hedged { results.len() } else { start };
                            for earlier in &mut results[past_start..upto] {
                                earlier.confidence = earlier.confidence.min(GUESS);
                            }
                        }
                        _ => {}
                    }
                }
                start
            };
            past = Some(found);
        }
        accepted
    }

    /// "Our text is First", with "Corinthians" still to come.
    pub(super) fn hold_ordinal(
        &mut self,
        tokens: &[Token<'_>],
        text: &str,
        held: bool,
        now: Instant,
    ) {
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
                self.pending_ordinal = Some((number, now, Some(false)));
            }
        }
        // "the first epistle of" then "John 1:9", or "1ˢᵗ" then "John 1:9".
        let end = tokens
            .iter()
            .rposition(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
        if let Some(number) = end.and_then(|end| trailing_epistle(tokens, end + 1, text)) {
            self.pending_ordinal = Some((number, now, Some(true)));
        } else if end.is_some_and(|end| trailing_unnumbered(tokens, end + 1)) {
            // 0 holds "the letter of" with no number: it can't be the Gospel.
            self.pending_ordinal = Some((0, now, Some(true)));
        }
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
            .and_then(|before| match tokens[before].kind {
                Kind::Ordinal(number) => Some(number),
                Kind::Word(word) => parser::ordinal(word),
                _ => None,
            });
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

    #[expect(
        clippy::too_many_arguments,
        reason = "one call site in each of two loops; a struct would only rename them"
    )]
    #[allow(clippy::too_many_lines)] // one pass over the mention keeps the cost flat
    pub(super) fn named_reference(
        &mut self,
        found: &BookMatch,
        tokens: &[Token<'_>],
        until: usize,
        text: &str,
        cue: bool,
        now: Instant,
        results: &mut Vec<Detection>,
    ) -> bool {
        let tail = token_span(tokens, found.end, until);
        // "Saint John's gospel chapter three verse sixteen": the book's own name for itself.
        let tail = match tail {
            [lead, rest @ ..]
                if lead.is_any(&["gospel", "letter", "epistle"])
                    && rest.first().is_some_and(parser::chapter_word)
                    && text[found.end..lead.start].starts_with(['\'', '\u{2019}']) =>
            {
                rest
            }
            _ => tail,
        };
        let before = prefix_before(tokens, Some(found));
        let said_chapter = parser::chapter_before(before, text);
        let said_verse = parser::verse_before(before);
        // "Turn to Luke 15," then "I mean Luke 16.": the fix names the chapter that replaces it.
        let fixes = self.anchor.is_some_and(|anchor| {
            anchor.book.number == found.book_number && matches!(anchor.phase, Phase::Chapter(_))
        }) && corrects(tokens, 0, found.start);
        let cue = cue || fixes || said_chapter.is_some() || said_verse.is_some();
        // "John chapter three" says it's the book, not the man. It still
        // waits for a verse rather than showing the chapter.
        let licensed = cue
            || tail
                .iter()
                .find(|token| !matches!(token.kind, Kind::Comma | Kind::Stop))
                .is_some_and(parser::chapter_word);
        if !licensed && name_or_age(&text[..found.start], found.book_number, tail) {
            let ends = tail
                .iter()
                .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop))
                && tail.iter().any(|token| token.kind == Kind::Stop);
            if ends && after_person_title(&text[..found.start]) {
                self.remember_name(Book::from(found), now);
            }
            return false;
        }
        let book = Book::from(found);
        let mention = &text[found.start..found.end];
        let abbreviated = !licensed && crate::direct::books::is_abbreviation(book.number, mention);
        let sung = self
            .song_talk_at
            .is_some_and(|at| now.duration_since(at) < ORDINAL_TIMEOUT)
            || self
                .first_song_talk
                .is_some_and(|first| first < before.len());
        let sentence_cap = sentence_capital(book.number, mention, &text[..found.start]);
        // "mic 1 2" is a microphone and "Dan 3 16" a phone extension, so a
        // short form with no cue is a card at most, and nothing in lowercase.
        if plain_word_is_talk(
            book.number,
            mention,
            (licensed, cue, sentence_cap),
            (tail, sung),
        ) || (abbreviated && mention.starts_with(char::is_lowercase))
        {
            return false;
        }
        // A sentence capital says nothing about the book, but "Numbers 6 24
        // says the Lord bless you" is real, so it's a card, not a drop.
        let common = match book.number {
            22 => mention.eq_ignore_ascii_case("song"),
            66 => mention.eq_ignore_ascii_case("revelation"),
            _ => crate::direct::books::is_ambiguous_book(book.number),
        };
        // A one-chapter book needs no chapter, so a near miss like "June 3"
        // would be a whole reference. Only take one after a cue.
        let single = verse_limit(book.number, 2).is_none();
        // "Mathew 6:33" is Whisper's spelling of the book when a verse follows, but only a card.
        let misheard = book.edits != 0 && common && !single && !licensed;
        let verse_follows = verse_said(tail) || pair_said(tail);
        if book.edits != 0 && (common || single) && !licensed && !(misheard && verse_follows) {
            return false;
        }
        let last = until == text.len();
        let (parsed, doubt) = parser::parse_book_tail_doubt(tail, book.number == 19, last)
            .map_or((None, false), |(address, doubt)| (Some(address), doubt));
        let address = match (parsed, said_chapter) {
            (
                Some(Address::Verse {
                    chapter: None,
                    first,
                    end,
                    also,
                }),
                Some(number),
            ) => Address::Verse {
                chapter: Some(number),
                first,
                end,
                also,
            },
            (Some(Address::Book) | None, Some(number)) => Address::Chapter {
                number,
                awaiting_verse: false,
                at_end: true,
                paused: true,
                talk: Talk::No,
            },
            (Some(Address::Chapter { number, .. }), None) if said_verse.is_some() => {
                Address::Verse {
                    chapter: Some(number),
                    first: said_verse.unwrap_or_default(),
                    end: None,
                    also: Also::NONE,
                }
            }
            (Some(address), _) => address,
            (None, None) => {
                self.remember_name(book, now);
                return false;
            }
        };
        // "Romans 828" and "John 316": the transcriber ran the chapter and verse together.
        let run_together = match address {
            Address::Chapter {
                number,
                awaiting_verse: false,
                ..
            } => split_digits(book.number, number, tail, text),
            _ => None,
        };
        let address = run_together.map_or(address, |(chapter, first)| Address::Verse {
            chapter: Some(chapter),
            first,
            end: None,
            also: Also::NONE,
        });
        if !licensed && common {
            match address {
                // "John" on its own, then "3:16" in the next fragment.
                Address::Book
                    if text[..found.start].trim().is_empty()
                        && tail
                            .iter()
                            .all(|token| matches!(token.kind, Kind::Comma | Kind::Stop)) =>
                {
                    self.remember(book, Phase::Book, now);
                    if let Some(anchor) = &mut self.anchor {
                        anchor.loose = true;
                    }
                    return false;
                }
                Address::Book => return false,
                Address::Verse { chapter: None, .. } if self.chapter_of(book).is_none() => {
                    return false
                }
                _ => {}
            }
        }
        let show_chapter = (cue || written_ordinal(mention)) && found.distance == 0;
        let end = tail
            .last()
            .map_or(found.end, |token| token.end)
            .min(found.end + 65);
        let snippet = &text[found.start..floor_char_boundary(text, end)];
        // "Jude 3 weeks ago" is talk, and only the number says it's a verse,
        // so without a cue it's a card the operator chooses, never queued.
        let before = parser::with_carry(&text[..found.start], self.carry.before());
        let looking_back = points_back(&before, &text[found.end..], true);
        let other = looking_back
            || misheard
            || abbreviated
            || (sentence_cap && !licensed && !has_colon_form(tail))
            || (!licensed && name_talk(book.number, &text[..found.start], tail))
            || single && !cue && matches!(address, Address::Chapter { .. })
            || parser::counts_plural(tail)
            || run_together.is_some()
            // "John 3 16, 17 and 19" may be counting. A colon or "verses" says it's a list.
            || matches!(address, Address::Verse { end, also, .. }
                    if also.len() > 1 || end.is_some() && also.len() == 1)
                && !has_colon_form(tail)
                && !tail.iter().any(parser::verse_word)
            // "X, not Y" keeps X only as an order that Y ends, and never when Y is X.
            || parser::refused_number(tail, book.number == 19)
                .is_some_and(|(at, same)| same || !refusal_stands((text, &*before), tokens, at));
        // A fix said after it that can't be read: neither is sure.
        let guess = other || doubt;
        let called = show_chapter && address == Address::Book;
        // "Romans 9 wrestles with" opens the sentence, so the plural is a verb. Later in
        // one, as in "Paul wrote Romans 2 letters home", it counts.
        let alone = !last_sentence(&before).chars().any(char::is_alphanumeric);
        let address = match address {
            Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk: Talk::Loose,
            } if !alone && parser::plural_after_number(tail) => Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk: Talk::No,
            },
            other => other,
        };
        let offer_chapter = match address {
            // A misheard name needs "chapter" or a call before the chapter is offered.
            Address::Chapter {
                at_end,
                paused,
                talk,
                ..
            } if found.distance == 0 || licensed => {
                let whole = ends_on_phrase(&before, WHOLE_CHAPTER);
                // "Pastor John, 5 minutes" and "Acts of kindness, 4 families": a name or a
                // word needs "chapter" or a cue before its number counts.
                let named = common || NAME_BOOKS.contains(&book.number);
                let called = self.anchor.is_some_and(|anchor| {
                    anchor.called
                        && anchor.phase == Phase::Book
                        && anchor.book.number == book.number
                });
                let ordered = reading_order(&before);
                // "Psalm 90, a prayer of Moses" names the chapter as surely as "Psalm 90." does,
                // and so does a short lead in before it: "Night watch, Psalm 134."
                let mut title = tail
                    .iter()
                    .skip_while(|token| token.kind != Kind::Comma)
                    .skip(1);
                let titled =
                    paused && talk == Talk::Clear && title.all(|token| token.kind != Kind::Comma);
                let heading = !named && short_lead(last_sentence(&before));
                // "Isaiah 40, thirty one verses." counts the verses about to be read.
                let counted = paused && verse_count(tail);
                let titled = titled || counted;
                let asked = whole
                    || (at_end || titled) && (alone || heading || called || ordered || counted);
                // With nothing asking for it, a word or a name needs its capital ("our job 1
                // is the children" is not Job), and "Song 5" is a song.
                let as_book = !named
                    || mention.starts_with(char::is_uppercase)
                        && !(book.number == 22 && mention.eq_ignore_ascii_case("song"));
                // "Job 38 is where God answers" talks about the chapter, so it's at most a card.
                // Loose talk after a word or a name needs "in" before it: "In John 17 Jesus
                // prays" but not "Mark 3 Sarah wants to know".
                let framed = before
                    .trim_end()
                    .rsplit(' ')
                    .next()
                    .is_some_and(|word| word.eq_ignore_ascii_case("in"));
                let given = named || GIVEN_NAMES.contains(&book.number);
                let talked = !abbreviated
                    && as_book
                    && match talk {
                        Talk::No => false,
                        Talk::Loose => framed || !given,
                        Talk::Clear => true,
                    };
                // "Revelation 21." said as the whole fragment points at the chapter. A name
                // ("Daniel 2.") gets a card, and "Mark, 10." with its comma stays quiet.
                let bare = alone
                    && as_book
                    && last
                    && paused
                    && !abbreviated
                    && tail.first().is_some_and(Token::is_number)
                    && tail
                        .iter()
                        .all(|token| token.is_number() || token.kind == Kind::Stop);
                let name = NAME_BOOKS.contains(&book.number) && !(licensed || whole || ordered);
                let open = licensed || whole || ordered || talked || bare;
                // A child's name opens the sentence ("Jonah 2 goals", "Little Isaiah 3 is in"),
                // where the book after a word in lowercase is said mid-sentence.
                let mid = before.trim_end().rsplit(' ').next().is_some_and(|word| {
                    word.starts_with(char::is_lowercase) && word.ends_with(char::is_alphabetic)
                });
                let loose_name = given && talk == Talk::Loose && !mid;
                (open || written_ordinal(mention) || !named && !abbreviated && !loose_name)
                    .then_some(
                        if asked && !guess && !((bare || titled) && name) && found.distance == 0 {
                            SURE_CHAPTER
                        } else {
                            GUESS
                        },
                    )
            }
            _ => None,
        };
        let start = results.len();
        let accepted = self.accept(book, address, snippet, now, offer_chapter, results);
        if let Some(anchor) = &mut self.anchor {
            anchor.called |= called;
            // "last week we read from Romans" then "8:28": the numbers can only be a card.
            anchor.loose |= looking_back && address == Address::Book && accepted;
            anchor.back = looking_back;
        }
        let chapter = results.get(start).map(|found| found.verse_ref.chapter);
        for found in results[start..].iter_mut().filter(|_| guess) {
            found.confidence = found.confidence.min(GUESS);
        }
        // "Romans 8:28, um, verse 38": the first stays the card it is, and the verse said after
        // the pause is the one asked for, as it is when the fragments come apart.
        if doubt && !other {
            let second = chapter.zip(parser::verse_after_pause(tail, book.number == 19));
            if let Some((chapter, first)) = second {
                let chapter = Some(chapter);
                let address = Address::Verse {
                    chapter,
                    first,
                    end: None,
                    also: Also::NONE,
                };
                self.accept(book, address, snippet, now, None, results);
            }
        }
        accepted
    }
}
