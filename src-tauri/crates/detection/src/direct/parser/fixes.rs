//! A chapter and verse with the fixes said after it: "John 3:16, sorry, 3:17".

use super::address::{address, chapter_word, ignore_intro, Address, Talk};
use super::corrections::correction_len;
use super::not_verses::{bare_pair, quantity_word, reads_as_time, unused_second, ITS};
use super::numbers::consume_number_at;
use super::ranges::bare_verse;
use super::refusals::{cancels, denies_verse, refusal_head, set_aside, talk_before_refusal};
use super::tokens::{is_filler, pause, Kind, Token, TokenSlice};

/// How many tokens after an address a fix may start in.
const REACH: usize = 8;

/// `address` with any spoken fix after it applied, and whether a fix was said
/// that could not be read as one. That is a reason to doubt the address.
pub(super) fn corrected(
    tokens: &[Token<'_>],
    named: Address,
    search_from: usize,
    (grouped, last): (bool, bool),
) -> (Address, bool) {
    let mut fixes = Fixes {
        tokens,
        grouped,
        last,
        address: named,
        chapter: match named {
            Address::Chapter { number, .. } => Some(number),
            Address::Verse { chapter, .. } => chapter,
            Address::Book => None,
        },
        fixed: false,
        end_at: search_from,
    };
    let limit = tokens.len().min(search_from.saturating_add(REACH));
    let mut index = search_from;
    let mut doubt = false;
    while index < limit {
        // A correction doesn't reach across sentences, unless the next
        // sentence opens with one: "John 3:16. Sorry, 3:17."
        if tokens[index].kind == Kind::Stop {
            index += 1;
            if !fixes.opens_with_fix(index) {
                break;
            }
        } else if let Some(marker) = fixes.marker_at(index, search_from) {
            index = marker.until;
            doubt |= fixes.apply(&marker);
        } else {
            index += 1;
        }
    }
    doubt |= fixes.leaves_a_second();
    (fixes.address, doubt)
}

/// Words that take the address back: "sorry", "no, not 3:16".
struct Marker {
    /// Where they start.
    at: usize,
    /// Where the correction ends. A verse it sets aside comes after that.
    from: usize,
    /// Where the marker ends, past a verse it only sets aside.
    until: usize,
    /// They call the verse off: "forget it".
    cancels: bool,
}

/// An address and what the fixes read so far have made of it.
struct Fixes<'a> {
    tokens: &'a [Token<'a>],
    /// Psalm numbers group as hundreds.
    grouped: bool,
    /// No other book is named after these tokens.
    last: bool,
    address: Address,
    chapter: Option<i32>,
    /// A correction already gave the address a fix.
    fixed: bool,
    /// Where the last thing said about this address ended.
    end_at: usize,
}

impl<'a> Fixes<'a> {
    /// Whether the sentence that starts at `at` opens with a correction. Setting the same verse
    /// aside opens one too: "John 3:16. Not 3:16. 3:18" and Pidgin "No be 3:16. Na 3:18".
    fn opens_with_fix(&self, at: usize) -> bool {
        let word =
            |at: usize, text: &str| self.tokens.get(at).is_some_and(|word| word.is_word(text));
        at < self.tokens.len()
            && (correction_len(self.tokens, at) > 0
                || word(at, "i") && word(at + 1, "mean")
                || self.denied_at(at) > 0)
    }

    /// How many tokens at `at` set this very verse aside, or 0.
    fn denied_at(&self, at: usize) -> usize {
        denies_verse(
            &self.tokens[at..],
            &self.address,
            (self.chapter, self.grouped),
        )
    }

    /// The marker that starts at `at`, for an address that ended at `address_end`.
    fn marker_at(&self, at: usize, address_end: usize) -> Option<Marker> {
        let words = correction_len(self.tokens, at);
        // "what I do thou knowest not now" is a quote: a "not now" that follows other talk is no
        // refusal of the item.
        let words = if words > 0 && talk_before_refusal(self.tokens, address_end, at) {
            0
        } else {
            words
        };
        // "John 3:16, not 3:16. 3:17": setting the same verse aside is a correction as well.
        let denied = if words == 0 { self.denied_at(at) } else { 0 };
        (words + denied > 0).then(|| Marker {
            at,
            from: at + words,
            until: at + words + denied,
            cancels: cancels(self.tokens, at, words),
        })
    }

    /// Reads what is said after `marker` and puts it in place of what it corrects. Returns
    /// whether it corrects the address with nothing that can be read.
    fn apply(&mut self, marker: &Marker) -> bool {
        let (said, refused) = self.past_refusal(marker);
        // "sorry, it's 11 30" says a time, not a chapter and verse: after
        // "it's" a bare pair of numbers can't move the chapter. "I mean 4 16"
        // is a plain correction and still can.
        let its = ends_on_its(&self.tokens[..marker.until]);
        // A time said after a fix is no verse: "it's 11 30", "12:15", "3 30 already".
        let time = reads_as_time(said, its, self.chapter);
        let fix = self
            .replacement(said)
            .filter(|(fix, _)| !(time || its && bare_pair(said) && self.moves_chapter(fix)));
        // A fix that names nothing readable leaves the first address a guess.
        // "John 3:16, my bad" alone changes nothing, and a time or a count is
        // a remark about something else, so the verse stands.
        let count = consume_number_at(said, 0)
            .is_some_and(|(_, end)| said.get(end).is_some_and(quantity_word));
        let number = said.first().is_some_and(Token::is_number);
        // A call off with nothing in its place doubts the verse whatever follows it: the "it is"
        // read after a fix ("sorry, it's 3:17") is talk after "forget it, it is not important".
        let doubt = fix.is_none()
            && (refused
                || marker.cancels
                || !its && self.says_it_was_wrong(marker, said)
                || !time && !its && !count && number);
        if let Some((fix, end)) = fix {
            self.fixed = true;
            self.end_at = self.tokens.len() - said.len() + end;
            self.put(fix, said);
        } else if time || its || count {
            // A time or a count is the explanation for what follows.
            self.end_at = self.tokens.len();
        } else {
            self.end_at = marker.until;
        }
        doubt
    }

    /// What is said after `marker`, and whether it turned a verse down first. "No, not 3:16"
    /// takes a verse back, then says the right one. The verse said after "not" or Pidgin "no
    /// be" is turned down whatever it is, so what is left of the first address is a card unless
    /// the right one follows.
    fn past_refusal(&self, marker: &Marker) -> (&'a [Token<'a>], bool) {
        let said = self.tokens[marker.from..].trim_start_matches(ignore_intro);
        let head = refusal_head(said);
        let set_aside = (head > 0)
            .then(|| set_aside(&said[head..], self.grouped))
            .flatten();
        let Some((chapter, verse, after)) = set_aside else {
            return (said, false);
        };
        let same = matches!(self.address, Address::Verse { first, .. } if first == verse)
            && chapter.is_none_or(|chapter| Some(chapter) == self.chapter);
        let rest = said[head + after..].trim_start_matches(|token| pause(token));
        let right = match rest {
            // "no, not 3:17 but 3:18" and "no, not 3:16 but rather 3:18" turn the wrong one
            // down and say the right one, as Pidgin "no be 3:16, na 3:18" does.
            [but, right @ ..] if but.is_any(&["but", "na"]) => {
                let right = right.trim_start_matches(ignore_intro);
                let right = right.strip_prefix_word("rather").unwrap_or(right);
                right.trim_start_matches(ignore_intro)
            }
            // "no, not 3:16, 3:17" takes the verse back, then says the right one.
            _ if same => rest.trim_start_matches(ignore_intro),
            _ => said,
        };
        (right, true)
    }

    /// The address `said` opens on, and where it ends.
    fn replacement(&self, said: &[Token<'_>]) -> Option<(Address, usize)> {
        let read = address(said, self.grouped);
        // "John 3:16, sorry, 17" says only the verse.
        let verse_only = matches!(self.address, Address::Verse { .. })
            && !said.first().is_some_and(chapter_word)
            && matches!(read, None | Some((Address::Chapter { .. }, _)));
        let bare = || {
            let (_, end) = consume_number_at(said, 0)?;
            Some((bare_verse(said, false)?, end))
        };
        verse_only
            .then(bare)
            .flatten()
            .or(read)
            .filter(|(fix, end)| !self.reads_as_count(fix, said, *end))
    }

    /// "I mean 4, 5" and "I mean 10:30 is when we meet" are a count and a time, not a fix.
    fn reads_as_count(&self, fix: &Address, said: &[Token<'_>], end: usize) -> bool {
        let runs_on = |token: &Token<'_>| {
            matches!(token.kind, Kind::Word(_))
                && !token.is_any(&["and", "to", "through", "thru", "till", "until"])
        };
        let apart = said.get(1).is_some_and(|token| token.kind == Kind::Comma)
            && said.get(2).is_some_and(Token::is_number);
        matches!(fix, Address::Verse { chapter: Some(chapter), .. } if Some(*chapter) != self.chapter)
            && said.first().is_some_and(Token::is_number)
            && (apart || said.get(end).is_some_and(runs_on))
    }

    /// Whether `fix` is a verse of another chapter than the one we're in.
    fn moves_chapter(&self, fix: &Address) -> bool {
        matches!(fix, Address::Verse { chapter: Some(chapter), .. }
            if self.chapter.is_some_and(|now| now != *chapter))
    }

    /// Words that end the text after a correction and fix nothing ("I mean the one before
    /// it", "I mean 3 people came") say the verse was not the one meant. "no, not one" is the
    /// quote in Romans 3:10, "it's 9 30, we must close" is a remark, and "sorry about that"
    /// after a fix is an apology. A book after them is read on its own.
    fn says_it_was_wrong(&self, marker: &Marker, said: &[Token<'_>]) -> bool {
        let quote = matches!(said, [not, one, ..] if not.is_word("not") && one.is_word("one"));
        // "sorry, my phone" is an apology and "no, no, that is right" keeps the verse, so only
        // "I mean" or a word that calls the verse wrong says it was not the one meant.
        let meant = || {
            self.tokens[marker.at..marker.from]
                .iter()
                .any(|token| token.is_word("mean"))
                || said
                    .iter()
                    .any(|token| token.is_any(&["wrong", "incorrect"]))
                || said
                    .windows(2)
                    .any(|pair| pair[0].is_word("not") && pair[1].is_word("it"))
        };
        let talks = || {
            said.iter()
                .take_while(|token| token.kind != Kind::Stop)
                .any(|token| matches!(token.kind, Kind::Word(word) if !is_filler(word)))
        };
        self.last && !self.fixed && !quote && meant() && talks()
    }

    /// Puts `fix` in place of the part of the address it corrects.
    fn put(&mut self, fix: Address, said: &[Token<'_>]) {
        match fix {
            Address::Verse {
                chapter,
                first,
                end,
                also,
            } => {
                self.chapter = chapter.or(self.chapter);
                self.address = Address::Verse {
                    chapter: self.chapter,
                    first,
                    end,
                    also,
                };
            }
            Address::Chapter { number, .. } if said.first().is_some_and(chapter_word) => {
                self.chapter = Some(number);
                self.address = match self.address {
                    Address::Verse {
                        first, end, also, ..
                    } => Address::Verse {
                        chapter: self.chapter,
                        first,
                        end,
                        also,
                    },
                    _ => Address::Chapter {
                        number,
                        awaiting_verse: false,
                        at_end: true,
                        paused: true,
                        talk: Talk::No,
                    },
                };
            }
            _ => {}
        }
    }

    /// A verse that something else follows and nothing explains is a guess.
    fn leaves_a_second(&self) -> bool {
        let Address::Verse {
            chapter,
            first,
            end,
            also,
        } = self.address
        else {
            return false;
        };
        unused_second(
            self.tokens,
            self.end_at,
            self.grouped,
            (chapter, first, end.unwrap_or(first)),
            also,
        )
    }
}

/// Whether `tokens` end on "it's" or "it is".
fn ends_on_its(tokens: &[Token<'_>]) -> bool {
    match tokens {
        [.., it, is] if it.is_word("it") && is.is_word("is") => true,
        [.., its] => its.is_any(ITS),
        [] => false,
    }
}
