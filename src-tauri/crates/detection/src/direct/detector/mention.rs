//! One book's name where it was said, and what the words round it say about it.

use super::between_names::refusal_stands;
use super::cues::{reading_order, WHOLE_CHAPTER};
use super::epistles::written_ordinal;
use super::formal_names::ordinal_of;
use super::person_names::{after_person_title, name_or_age, name_talk, GIVEN_NAMES, NAME_BOOKS};
use super::said_numbers::{
    has_colon_form, pair_said, plain_word_is_talk, short_lead, split_digits, verse_count,
    verse_said,
};
use super::whole_chapters::SURE_CHAPTER;
use super::{Book, Heard, Line, GUESS};
use crate::direct::automaton::BookMatch;
use crate::direct::books::{is_abbreviation, is_ambiguous_book};
use crate::direct::parser::{self, Address, Kind, Talk, Token};
use crate::direct::sentences::{
    ends_on_phrase, floor_char_boundary, last_sentence, prefix_before, sentence_capital, token_span,
};

/// A book's name in a line, with the words up to the next one.
#[expect(
    clippy::struct_excessive_bools,
    reason = "each flag is one plain fact about the name"
)]
pub(super) struct Mention<'a> {
    line: Line<'a>,
    found: &'a BookMatch,
    pub(super) book: Book,
    /// The name as the transcript spells it.
    name: &'a str,
    /// The line up to the name, as text and as tokens.
    pub(super) before: &'a str,
    pub(super) words_before: &'a [Token<'a>],
    /// The words after the name, up to the next one.
    pub(super) tail: &'a [Token<'a>],
    /// No other name comes after this one.
    last: bool,
    /// "Chapter 3 of John" and "verse 16 of John 3" say the number first.
    said_chapter: Option<i32>,
    said_verse: Option<i32>,
    /// The words before the name call for it: "turn to".
    cue: bool,
    /// A cue, or "chapter" after the name, says it is the book and not a man or a word.
    /// "John chapter three" still waits for a verse rather than showing the chapter.
    pub(super) licensed: bool,
    /// A short form with nothing calling for it: "Dan 3 16".
    abbreviated: bool,
    /// The name opens its sentence, so its capital says nothing about the book.
    sentence_cap: bool,
    /// The name is a plain word or a first name too.
    pub(super) common: bool,
    /// The book has one chapter.
    single: bool,
}

impl<'a> Mention<'a> {
    /// `until` is where the next name starts, and `cue` whether this one was called for.
    pub(super) fn new(line: Line<'a>, found: &'a BookMatch, until: usize, cue: bool) -> Self {
        let text = line.text;
        let book = Book::from(found);
        let before = &text[..found.start];
        let name = &text[found.start..found.end];
        let tail = after_own_title(token_span(line.tokens, found.end, until), text, found);
        let words_before = prefix_before(line.tokens, Some(found));
        // "Chapter 18 of the first book of Kings".
        let ahead = match words_before {
            [ahead @ .., the] if the.is_word("the") && opens_on_ordinal(line, found) => ahead,
            all => all,
        };
        let said_chapter = parser::chapter_before(ahead, text);
        let said_verse = parser::verse_before(ahead);
        let cue = cue || said_chapter.is_some() || said_verse.is_some();
        let first_word = tail.iter().find(|token| !is_pause(token));
        let licensed = cue || first_word.is_some_and(parser::chapter_word);
        Self {
            line,
            found,
            book,
            name,
            before,
            words_before,
            tail,
            last: until == text.len(),
            said_chapter,
            said_verse,
            cue,
            licensed,
            abbreviated: !licensed && is_abbreviation(book.number, name),
            sentence_cap: sentence_capital(book.number, name, before),
            common: match book.number {
                22 => name.eq_ignore_ascii_case("song"),
                66 => name.eq_ignore_ascii_case("revelation"),
                number => is_ambiguous_book(number),
            },
            single: book.has_one_chapter(),
        }
    }

    /// Psalms are numbered past 100, so their numbers group differently.
    pub(super) fn in_psalms(&self) -> bool {
        self.book.number == 19
    }

    /// The line after the name.
    pub(super) fn after(&self) -> &'a str {
        &self.line.text[self.found.end..]
    }

    /// The name and what follows it, for the operator's card.
    pub(super) fn heard(&self) -> Heard<'a> {
        let end = self.tail.last().map_or(self.found.end, |token| token.end);
        let end = floor_char_boundary(self.line.text, end.min(self.found.end + 65));
        Heard {
            snippet: &self.line.text[self.found.start..end],
            at: self.line.now,
        }
    }

    /// Whether this is a man or an age, and nothing says it's the book.
    pub(super) fn is_person(&self) -> bool {
        !self.licensed && name_or_age(self.before, self.book.number, self.tail)
    }

    /// "The prophet Jeremiah." is a sentence of its own, so a chapter may still come.
    pub(super) fn is_titled_sentence(&self) -> bool {
        self.has_no_words_after()
            && self.tail.iter().any(|token| token.kind == Kind::Stop)
            && after_person_title(self.before)
    }

    /// Whether the name is the whole line: "John" on its own, then "3:16".
    pub(super) fn is_whole_line(&self) -> bool {
        self.before.trim().is_empty() && self.has_no_words_after()
    }

    fn has_no_words_after(&self) -> bool {
        self.tail.iter().all(is_pause)
    }

    /// Whether the name is a plain word or a near miss here, so nothing is read from it.
    /// `sung` says song talk came just before it.
    pub(super) fn is_talk(&self, sung: bool) -> bool {
        // "mic 1 2" is a microphone and "Dan 3 16" a phone extension, so a
        // short form with no cue is a card at most, and nothing in lowercase.
        if self.abbreviated && self.name.starts_with(char::is_lowercase)
            || plain_word_is_talk(
                self.book.number,
                self.name,
                (self.licensed, self.cue, self.sentence_cap),
                (self.tail, sung),
            )
        {
            return true;
        }
        // A one-chapter book needs no chapter, so a near miss like "June 3"
        // would be a whole reference. Only take one after a cue.
        self.book.edits != 0
            && (self.common || self.single)
            && !self.licensed
            && !(self.is_misheard() && (verse_said(self.tail) || pair_said(self.tail)))
    }

    /// "Mathew 6:33" is Whisper's spelling of the book when a verse follows, but only a card.
    fn is_misheard(&self) -> bool {
        self.book.edits != 0 && self.common && !self.single && !self.licensed
    }

    /// The chapter and verse said with the name, and whether a fix said after them can't be
    /// read. `None` when the name has no number.
    pub(super) fn address(&self) -> Option<(Address, bool)> {
        let (parsed, doubt) =
            parser::parse_book_tail_doubt(self.tail, self.in_psalms(), self.last).unzip();
        let address = match (parsed, self.said_chapter, self.said_verse) {
            (
                Some(Address::Verse {
                    chapter: None,
                    first,
                    end,
                    also,
                }),
                chapter @ Some(_),
                _,
            ) => Address::Verse {
                chapter,
                first,
                end,
                also,
            },
            (Some(Address::Book) | None, Some(number), _) => {
                parser::verse_said_on(self.tail, number).unwrap_or(Address::Chapter {
                    number,
                    awaiting_verse: false,
                    at_end: true,
                    paused: true,
                    talk: Talk::No,
                })
            }
            (Some(Address::Chapter { number, .. }), None, Some(first)) => {
                Address::one_verse(number, first)
            }
            (address, ..) => address?,
        };
        Some((address, doubt.unwrap_or(false)))
    }

    /// "Romans 828" and "John 316": the transcriber ran the chapter and verse together.
    pub(super) fn split_run(&self, address: Address) -> Option<Address> {
        let Address::Chapter {
            number,
            awaiting_verse: false,
            ..
        } = address
        else {
            return None;
        };
        split_digits(self.book.number, number, self.tail, self.line.text)
            .map(|(chapter, first)| Address::one_verse(chapter, first))
    }

    /// Whether the words round `address` leave it a card the operator chooses. `before` is
    /// the line up to the name, with the sentence the last fragment left open.
    pub(super) fn is_card(&self, address: Address, before: &str) -> bool {
        let colon = has_colon_form(self.tail);
        // "Jude 3 weeks ago" is talk, and only the number says it's a verse,
        // so without a cue it's a card the operator chooses, never queued.
        let lone_number = self.single && !self.cue && matches!(address, Address::Chapter { .. });
        // "John 3 16, 17 and 19" may be counting. A colon or "verses" says it's a list.
        let counting = matches!(address, Address::Verse { end, also, .. }
                if also.len() > 1 || end.is_some() && also.len() == 1)
            && !colon
            && !self.tail.iter().any(parser::verse_word);
        // "X, not Y" keeps X only as an order that Y ends, and never when Y is X.
        let refused = || {
            parser::refused_number(self.tail, self.in_psalms()).is_some_and(|(at, same)| {
                same || !refusal_stands((self.line.text, before), self.line.tokens, at)
            })
        };
        self.is_misheard()
            || self.abbreviated
            || self.sentence_cap && !self.licensed && !colon
            || !self.licensed && name_talk(self.book.number, self.before, self.tail)
            || lone_number
            || parser::counts_plural(self.tail)
            || counting
            || refused()
    }

    /// "Romans 9 wrestles with" opens the sentence, so the plural is a verb. Later in
    /// one, as in "Paul wrote Romans 2 letters home", it counts.
    pub(super) fn without_counted_talk(&self, address: Address, before: &str) -> Address {
        match address {
            Address::Chapter {
                number,
                awaiting_verse,
                at_end,
                paused,
                talk: Talk::Loose,
            } if !opens_sentence(before) && parser::plural_after_number(self.tail) => {
                Address::Chapter {
                    number,
                    awaiting_verse,
                    at_end,
                    paused,
                    talk: Talk::No,
                }
            }
            other => other,
        }
    }

    /// Whether the name alone opens the book for a chapter said next: "please turn to Isaiah".
    pub(super) fn calls_book(&self, address: Address) -> bool {
        address == Address::Book && self.book.edits == 0 && (self.cue || written_ordinal(self.name))
    }

    /// How sure a chapter said with no verse is, or `None` when it's too thin to offer.
    /// `guess` says the reference is a card anyway, and `called` that the book was called for
    /// before its chapter came.
    pub(super) fn chapter_offer(
        &self,
        address: Address,
        before: &str,
        (guess, called): (bool, bool),
    ) -> Option<f64> {
        let Address::Chapter {
            at_end,
            paused,
            talk,
            ..
        } = address
        else {
            return None;
        };
        // A misheard name needs "chapter" or a call before the chapter is offered.
        if self.book.edits != 0 && !self.licensed {
            return None;
        }
        let alone = opens_sentence(before);
        let whole = ends_on_phrase(before, WHOLE_CHAPTER);
        let ordered = reading_order(before);
        // "Isaiah 40, thirty one verses." counts the verses about to be read.
        let counted = paused && verse_count(self.tail);
        // "Psalm 90, a prayer of Moses" names the chapter as surely as "Psalm 90." does,
        // and so does a short lead in before it: "Night watch, Psalm 134."
        let titled = counted || paused && talk == Talk::Clear && self.has_one_title_after();
        let heading = !self.is_word_or_name() && short_lead(last_sentence(before));
        let bare = alone && paused && self.is_only_a_number();
        let said_plainly = self.licensed || whole || ordered;
        let offered = said_plainly
            || bare
            || self.is_talked_about(talk, before)
            || self.names_only_a_book(talk, before);
        if !offered {
            return None;
        }
        let asked =
            whole || (at_end || titled) && (alone || heading || called || ordered || counted);
        let name = NAME_BOOKS.contains(&self.book.number) && !said_plainly;
        let sure = asked && !guess && !((bare || titled) && name) && self.book.edits == 0;
        Some(if sure { SURE_CHAPTER } else { GUESS })
    }

    /// "Pastor John, 5 minutes" and "Acts of kindness, 4 families": a name or a
    /// word needs "chapter" or a cue before its number counts.
    fn is_word_or_name(&self) -> bool {
        self.common || NAME_BOOKS.contains(&self.book.number)
    }

    /// With nothing asking for it, a word or a name needs its capital ("our job 1
    /// is the children" is not Job), and "Song 5" is a song.
    fn is_written_as_a_book(&self) -> bool {
        !self.is_word_or_name()
            || self.name.starts_with(char::is_uppercase)
                && !(self.book.number == 22 && self.name.eq_ignore_ascii_case("song"))
    }

    /// Whether what follows the number is one title at most: "Psalm 90, a prayer of Moses".
    fn has_one_title_after(&self) -> bool {
        let mut clauses = self
            .tail
            .iter()
            .skip_while(|token| token.kind != Kind::Comma);
        clauses.next();
        clauses.all(|token| token.kind != Kind::Comma)
    }

    /// "Revelation 21." said as the whole fragment points at the chapter. A name
    /// ("Daniel 2.") gets a card, and "Mark, 10." with its comma stays quiet.
    fn is_only_a_number(&self) -> bool {
        self.is_written_as_a_book()
            && self.last
            && !self.abbreviated
            && self.tail.first().is_some_and(Token::is_number)
            && self
                .tail
                .iter()
                .all(|token| token.is_number() || token.kind == Kind::Stop)
    }

    /// "Job 38 is where God answers" talks about the chapter, so it's at most a card.
    /// Loose talk after a word or a name needs "in" before it: "In John 17 Jesus
    /// prays" but not "Mark 3 Sarah wants to know".
    fn is_talked_about(&self, talk: Talk, before: &str) -> bool {
        let framed = || last_word(before).is_some_and(|word| word.eq_ignore_ascii_case("in"));
        !self.abbreviated
            && self.is_written_as_a_book()
            && match talk {
                Talk::No => false,
                Talk::Loose => !self.is_given_name() || framed(),
                Talk::Clear => true,
            }
    }

    fn is_given_name(&self) -> bool {
        self.is_word_or_name() || GIVEN_NAMES.contains(&self.book.number)
    }

    /// Whether the name can only be the book: "1st John", or one that is no word and no man.
    fn names_only_a_book(&self, talk: Talk, before: &str) -> bool {
        // A child's name opens the sentence ("Jonah 2 goals", "Little Isaiah 3 is in"),
        // where the book after a word in lowercase is said mid-sentence.
        let mid_sentence = || {
            last_word(before).is_some_and(|word| {
                word.starts_with(char::is_lowercase) && word.ends_with(char::is_alphabetic)
            })
        };
        let is_child =
            || GIVEN_NAMES.contains(&self.book.number) && talk == Talk::Loose && !mid_sentence();
        written_ordinal(self.name) || !self.is_word_or_name() && !self.abbreviated && !is_child()
    }
}

/// The words after a name, without the book's own name for itself: "Saint John's gospel
/// chapter three verse sixteen".
fn after_own_title<'a>(tail: &'a [Token<'a>], text: &str, found: &BookMatch) -> &'a [Token<'a>] {
    match tail {
        [lead, rest @ ..]
            if lead.is_any(&["gospel", "letter", "epistle"])
                && rest.first().is_some_and(parser::chapter_word)
                && text[found.end..lead.start].starts_with(['\'', '\u{2019}']) =>
        {
            rest
        }
        _ => tail,
    }
}

fn is_pause(token: &Token<'_>) -> bool {
    matches!(token.kind, Kind::Comma | Kind::Stop)
}

/// Whether nothing was said yet in the sentence `before` leaves open.
fn opens_sentence(before: &str) -> bool {
    !last_sentence(before).chars().any(char::is_alphanumeric)
}

fn last_word(text: &str) -> Option<&str> {
    text.trim_end().rsplit(' ').next()
}

/// A book named by its number first: "the first book of Kings", "1st John".
fn opens_on_ordinal(line: Line<'_>, found: &BookMatch) -> bool {
    line.tokens
        .iter()
        .find(|token| token.start >= found.start)
        .is_some_and(|token| ordinal_of(token).is_some())
}
