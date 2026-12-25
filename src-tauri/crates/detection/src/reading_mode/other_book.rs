//! Whether a chapter was named in another book than the open one: "Kings chapter 18", "chapter 13
//! of the first letter to the Corinthians".

use crate::direct::automaton::BookMatcher;
use crate::direct::books::{is_abbreviation, FAMILY_NAMES};
use crate::direct::parser::{self, consume_number_at, tokenize, Kind, Token};

/// Words said between a chapter and its book: "chapter 18 of the first book of Kings".
const ON_THE_WAY: &[&str] = &[
    "of", "the", "in", "from", "to", "book", "letter", "epistle", "gospel", "according", "by",
    "saint", "st", "apostle", "prophet",
];

/// Whether `text`, with its capitals as heard, names a chapter of another book than `open`. A
/// family name ("Corinthians") is each of its books. A name without a capital is a word: "one of
/// the kings, chapter 5".
pub(super) fn names_another_book(text: &str, open: i32) -> bool {
    let tokens = tokenize(text);
    let books = BookMatcher::shared().find_books(text);
    let families = tokens.iter().filter_map(|token| {
        let (_, family) = FAMILY_NAMES.iter().find(|(name, _)| token.is_word(name))?;
        Some((token.start, token.end, *family))
    });
    books
        .iter()
        .filter(|book| !is_abbreviation(book.book_number, &text[book.start..book.end]))
        .map(|book| (book.start, book.end, std::slice::from_ref(&book.book_number)))
        .chain(families)
        .filter(|(start, _, books)| {
            !books.contains(&open) && text[*start..].starts_with(|ch: char| !ch.is_lowercase())
        })
        .any(|(start, end, _)| {
            let before = tokens.partition_point(|token| token.start < start);
            let after = tokens.partition_point(|token| token.start < end);
            chapter_follows(&tokens[after..]) || chapter_leads(&tokens[..before])
        })
}

/// "Kings, chapter 18", or "Romans 8." with nothing after its number but a verse.
fn chapter_follows(after: &[Token<'_>]) -> bool {
    let commas = after.iter().take_while(|token| token.kind == Kind::Comma).count();
    let after = &after[commas..];
    if after.first().is_some_and(|word| word.is_word("chapter")) {
        return true;
    }
    consume_number_at(after, 0).is_some_and(|(_, end)| {
        after.get(end).is_none_or(|next| {
            matches!(next.kind, Kind::Stop | Kind::Colon) || next.is_word("verse")
        })
    })
}

/// "Chapter 18 of", "chapter 13 of the first letter to the".
fn chapter_leads(before: &[Token<'_>]) -> bool {
    let of = |token: &Token<'_>| token.is_any(&["of", "in", "from"]);
    let ordinal = |token: &Token<'_>| match token.kind {
        Kind::Ordinal(_) => true,
        Kind::Word(word) => parser::ordinal(word).is_some(),
        _ => false,
    };
    let Some(at) = before.iter().rposition(|token| {
        !(token.is_any(ON_THE_WAY) || ordinal(token))
    }) else {
        return false;
    };
    // The words between have to open with "of": "chapter 5, the Kings" names no book's chapter.
    if !before.get(at + 1).is_some_and(of) {
        return false;
    }
    let numbered = &before[..=at];
    numbered
        .iter()
        .rposition(|token| token.is_word("chapter"))
        .and_then(|chapter| consume_number_at(numbered, chapter + 1))
        .is_some_and(|(_, end)| end > at)
}
