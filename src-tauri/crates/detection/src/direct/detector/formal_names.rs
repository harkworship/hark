//! Numbered books named in full: "the first book of Kings", "the second letter of Paul to Timothy",
//! "Peter's first letter".

use super::epistles::{is_hesitation, letter_word, skip_before_name, superscript_ordinal};
use super::Joins;
use crate::direct::automaton::BookMatch;
use crate::direct::books::{BOOKS, FAMILY_NAMES};
use crate::direct::parser::{self, Kind, Token};

/// The books of Moses, by their old name: "the second book of Moses, called Exodus".
const MOSES: &[i32] = &[1, 2, 3, 4, 5];
/// The letters of Paul that are numbered.
const PAULS: std::ops::RangeInclusive<i32> = 46..=55;

/// Words that say whose letter it is, between "first letter" and "to the Corinthians".
const AUTHOR: &[&str] = &[
    "paul", "he", "from", "by", "wrote", "writes", "written", "that", "which",
];

/// The number a word says: "first" or "1st".
pub(super) fn ordinal_of(token: &Token<'_>) -> Option<i32> {
    match token.kind {
        Kind::Ordinal(number) => Some(number),
        Kind::Word(word) => parser::ordinal(word),
        _ => None,
    }
}

/// The number in "first epistle of" or "second book of the", said right before the token at
/// `index`, and the token it is said with. "The first letter, John 4 8" has no "of", but a
/// book needs one.
pub(super) fn numbered_writing(tokens: &[Token<'_>], index: usize) -> Option<(i32, usize)> {
    let at = skip_before_name(tokens, index);
    let writing = at.checked_sub(1)?;
    let of = || tokens[at..index].iter().any(|token| token.is_word("of"));
    if !(letter_word(&tokens[writing]) || tokens[writing].is_word("book") && of()) {
        return None;
    }
    let said = writing.checked_sub(1)?;
    Some((ordinal_of(&tokens[said])?, said))
}

/// Where the words that say whose letter it is begin: "of Paul to the" before "Corinthians".
fn before_author(tokens: &[Token<'_>], index: usize) -> usize {
    let mut at = skip_before_name(tokens, index);
    while at > 0 && tokens[at - 1].is_any(AUTHOR) {
        at = skip_before_name(tokens, at - 1);
    }
    at
}

/// Adds the books in `tokens` named in full, in place of any name read inside them. `held` is
/// the number the fragment before ended on, as in "the first book of" then "Kings chapter 18".
/// A number the name has no book for, as in "the third book of Kings", adds none.
pub(super) fn formal_names(
    names: &mut Vec<BookMatch>,
    tokens: &[Token<'_>],
    held: Option<(i32, Joins)>,
) {
    for index in 0..tokens.len() {
        let Some(found) = named_in_full(tokens, index, held).or_else(|| possessive(tokens, index))
        else {
            continue;
        };
        names.retain(|name| name.end <= found.start || name.start >= found.end);
        names.push(found);
        names.sort_by_key(|name| name.start);
    }
}

/// The book whose shared name is the token at `index`.
fn named_in_full(
    tokens: &[Token<'_>],
    index: usize,
    held: Option<(i32, Joins)>,
) -> Option<BookMatch> {
    let name = &tokens[index];
    let books = FAMILY_NAMES
        .iter()
        .find(|(family, _)| name.is_word(family))
        .map(|&(_, books)| books)
        .or_else(|| name.is_word("moses").then_some(MOSES))?;
    let author = before_author(tokens, index);
    let (number, from) = numbered_writing(tokens, index)
        .or_else(|| numbered_writing(tokens, author))
        .or_else(|| joined(tokens, (author, index), held?).map(|number| (number, index)))?;
    let book = *books.get(usize::try_from(number - 1).ok()?)?;
    if from == index && !fits(held?.1, book) {
        return None;
    }
    book_match(book, &tokens[from], name)
}

/// The number held from the fragment before, when the name at `index` opens this one and goes on
/// to its chapter. Only "the first letter of" makes a book of a lone "Peter": "Second." then
/// "Peter." may call the man.
fn joined(
    tokens: &[Token<'_>],
    (opens, index): (usize, usize),
    (number, joins): (i32, Joins),
) -> Option<i32> {
    let mut after = tokens[index + 1..]
        .iter()
        .filter(|token| !matches!(token.kind, Kind::Comma | Kind::Stop));
    let goes_on = after.next().map_or(joins != Joins::Any, |token| {
        token.is_number() || parser::chapter_word(token)
    });
    (opens == 0 && goes_on).then_some(number)
}

/// Whether a number held with `joins` can be `book`'s.
fn fits(joins: Joins, book: i32) -> bool {
    match joins {
        Joins::Loosely => false,
        Joins::Any | Joins::Book | Joins::BookToName => true,
        Joins::Letter => book >= *PAULS.start(),
        Joins::Paul => PAULS.contains(&book),
    }
}

/// "Peter's second letter": the letter is the book, so the match spans all three words.
fn possessive(tokens: &[Token<'_>], index: usize) -> Option<BookMatch> {
    let [owner, said, letter, ..] = &tokens[index..] else {
        return None;
    };
    let Kind::Word(word) = owner.kind else {
        return None;
    };
    let base = word
        .strip_suffix("'s")
        .or_else(|| word.strip_suffix("’s"))?;
    let (before, letters) = if base.eq_ignore_ascii_case("peter") {
        (59, 2)
    } else if base.eq_ignore_ascii_case("john") {
        (61, 3)
    } else {
        return None;
    };
    let number = ordinal_of(said).filter(|number| (1..=letters).contains(number))?;
    letter_word(letter)
        .then(|| book_match(before + number, owner, letter))
        .flatten()
}

fn book_match(number: i32, from: &Token<'_>, to: &Token<'_>) -> Option<BookMatch> {
    let info = BOOKS.iter().find(|book| book.number == number)?;
    Some(BookMatch {
        book_number: number,
        book_name: info.name,
        start: from.start,
        end: to.end,
        distance: 0,
    })
}

/// The number a fragment ends on, with its book still to come: "the first epistle of", "second
/// letter of Paul to the", "the first book of" or "1ˢᵗ". `end` is the number of tokens counted.
pub(super) fn trailing_number(
    tokens: &[Token<'_>],
    end: usize,
    text: &str,
) -> Option<(i32, Joins)> {
    let of_three = |number: &i32| (1..=3).contains(number);
    if let Some((number, said)) = numbered_writing(tokens, end) {
        if letter_word(&tokens[said + 1]) {
            return Some((number, Joins::Letter)).filter(|(number, _)| of_three(number));
        }
        return Some((number, Joins::Book));
    }
    if let Some((number, said)) = numbered_writing(tokens, before_author(tokens, end)) {
        return letter_word(&tokens[said + 1]).then_some((number, Joins::Paul));
    }
    if let [.., said, book] = &tokens[..end] {
        if book.is_word("book") {
            return ordinal_of(said).map(|number| (number, Joins::BookToName));
        }
    }
    superscript_ordinal(tokens, end, text)
        .filter(|_| end == 1)
        .map(|number| (number, Joins::Letter))
}

/// Whether "the first book" goes on with "of Kings".
pub(super) fn goes_on_with_of(tokens: &[Token<'_>]) -> bool {
    tokens
        .iter()
        .find(|token| !is_hesitation(token))
        .is_some_and(|token| token.is_word("of"))
}
