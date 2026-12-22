//! Letters named in full: "the first epistle of John", "Peter's second letter", "Corinthians".

use crate::direct::automaton::BookMatch;
use crate::direct::books::{BOOKS, FAMILY_NAMES};
use crate::direct::parser::{self, Address, Kind, Token};
use crate::direct::verse_limits::verse_limit;

/// The last number of "12 1, 2" when "Corinthians" (or "Corinth") may follow:
/// it could be the book's, so the range waits for the next fragment.
pub(super) fn ends_on_book_number(tokens: &[Token<'_>]) -> Option<i32> {
    let starts_a_book = |token: &Token<'_>| {
        matches!(token.kind, Kind::Word(word) if word.len() >= 3
        && BOOKS.iter().any(|book| {
            book.name.starts_with(|ch: char| ch.is_ascii_digit())
                && book.name[2..].to_ascii_lowercase().starts_with(&word.to_ascii_lowercase())
        }))
    };
    let end = tokens.len() - usize::from(tokens.last().is_some_and(starts_a_book));
    let [.., first, comma, last] = &tokens[..end] else {
        return None;
    };
    let number = parser::only_number(std::slice::from_ref(last))?;
    (first.is_number() && comma.kind == Kind::Comma && (1..=3).contains(&number)).then_some(number)
}

/// A mention that starts with a digit ordinal, like "1st John".
pub(super) fn written_ordinal(mention: &str) -> bool {
    mention.split([' ', '-']).next().is_some_and(|prefix| {
        prefix.as_bytes().first().is_some_and(u8::is_ascii_digit)
            && parser::ordinal(prefix).is_some()
    })
}

/// The books a family name like "Corinthians" could be, when one is followed
/// by a number or "chapter".
pub(super) fn family_mention(tokens: &[Token<'_>], text: &str) -> Option<&'static [i32]> {
    let family_of = |token: &Token<'_>| {
        FAMILY_NAMES
            .iter()
            .find(|(family, _)| token.is_word(family))
            .map(|&(_, members)| members)
    };
    let numbered = tokens.windows(2).find_map(|pair| {
        if !(pair[1].is_number() || parser::chapter_word(&pair[1])) {
            return None;
        }
        family_of(&pair[0])
    });
    // "Paul says to the Corinthians, love is patient" has no number, but a
    // capitalised family name is still the book and not the anchor.
    numbered.or_else(|| {
        tokens
            .iter()
            .filter(|token| text[token.start..].starts_with(char::is_uppercase))
            .find_map(family_of)
    })
}

/// A letter or epistle, as in "the first epistle of John".
pub(super) fn letter_word(token: &Token<'_>) -> bool {
    token.is_any(&["epistle", "epistles", "letter", "letters"])
}

/// Words that can lead into "first letter" without naming another owner.
pub(super) fn is_johns_letter_word(token: &Token<'_>) -> bool {
    !matches!(token.kind, Kind::Word(_))
        || token.is_any(&[
            "in", "his", "the", "this", "that", "a", "and", "also", "again", "then", "now", "so",
            "but", "of", "says", "said", "writes", "wrote", "tells", "john", "john's", "johns",
            "st", "saint", "apostle", "um", "uh", "er", "ah", "hmm", "to", "he", "who", "later",
            "next",
        ])
}

/// A filler word or a pause: nothing said that should drop a held ordinal.
pub(super) fn is_hesitation(token: &Token<'_>) -> bool {
    token.is_any(&["um", "uh", "er", "ah", "erm", "hmm"])
        || matches!(
            token.kind,
            Kind::Comma | Kind::Stop | Kind::Dash | Kind::Colon
        )
}

/// Words that can sit between "first epistle" and "John" without naming
/// anyone else: "of Saint John", "of the apostle John", "epistle general of John".
const BEFORE_JOHN: &[&str] = &[
    "the", "of", "to", "st", "saint", "apostle", "general", "um", "uh", "er", "ah", "hmm",
];

/// Where the run of `BEFORE_JOHN` words, commas, colons and dashes that ends at
/// `index` begins. A full stop only counts after "St".
fn skip_before_name(tokens: &[Token<'_>], index: usize) -> usize {
    let mut at = index;
    while at > 0 {
        let token = &tokens[at - 1];
        let abbreviated = token.kind == Kind::Stop
            && at > 1
            && tokens[at - 2].is_any(&["st"])
            && tokens[at - 1].start == tokens[at - 2].end;
        if token.is_any(BEFORE_JOHN)
            || matches!(token.kind, Kind::Comma | Kind::Colon | Kind::Dash)
            || abbreviated
        {
            at -= 1;
        } else {
            break;
        }
    }
    at
}

/// "first epistle of", "second letter to the" before the token at `index`:
/// the number the book carries. "The first letter, John 4 8" has no "of".
fn epistle_ordinal(tokens: &[Token<'_>], index: usize) -> Option<i32> {
    let at = skip_before_name(tokens, index);
    let at = at.checked_sub(1).filter(|&i| letter_word(&tokens[i]))?;
    // Two spaces of words, "of" and "the", are the usual; no words at all is
    // only a letter said right before the name, as in "first letter, John".
    match tokens.get(at.checked_sub(1)?)?.kind {
        Kind::Ordinal(number) => Some(number),
        Kind::Word(word) => parser::ordinal(word),
        _ => None,
    }
}

/// "1ˢᵗ John": the superscript letters make one token with the digit, which
/// reads as no ordinal, so the digit tells which epistle.
fn superscript_ordinal(tokens: &[Token<'_>], index: usize, text: &str) -> Option<i32> {
    let token = tokens.get(index.checked_sub(1)?)?;
    let word = &text[token.start..token.end];
    let (digit, tail) = word.split_at_checked(1)?;
    if !["ˢᵗ", "ⁿᵈ", "ʳᵈ"].contains(&tail) {
        return None;
    }
    digit.parse().ok().filter(|number| (1..=3).contains(number))
}

/// Spoken epistle names that the book list reads as the Gospel: "the first
/// epistle of John" and "1ˢᵗ John" are 1 John, not John. "The epistle of
/// John" with no number could be any of three, so it is dropped.
pub(super) fn spoken_epistles(matches: &mut Vec<BookMatch>, tokens: &[Token<'_>], text: &str) {
    if !matches.iter().any(|found| found.book_number == 43) {
        return;
    }
    matches.retain_mut(|found| {
        if found.book_number != 43 {
            return true;
        }
        let index = tokens.partition_point(|token| token.start < found.start);
        let ordinal = epistle_ordinal(tokens, index)
            .or_else(|| superscript_ordinal(tokens, index, text))
            .filter(|number| (1..=3).contains(number));
        if let Some(number) = ordinal {
            if let Some(info) = BOOKS.iter().find(|book| book.number == 61 + number) {
                found.book_number = info.number;
                found.book_name = info.name;
            }
            return true;
        }
        // "The epistle of John" says no number, so it can't be the Gospel either.
        let at = skip_before_name(tokens, index);
        let named = at > 0
            && letter_word(&tokens[at - 1])
            && tokens[at..index]
                .iter()
                .any(|token| token.is_any(&["of", "to"]));
        !named
    });
}

/// The epistle number a fragment ends on, as in "the first epistle of",
/// "second letter to the" or "1ˢᵗ": `end` is the number of tokens counted.
pub(super) fn trailing_epistle(tokens: &[Token<'_>], end: usize, text: &str) -> Option<i32> {
    let at = skip_before_name(tokens, end);
    if at < end && at > 0 && letter_word(&tokens[at - 1]) {
        let ordinal = at
            .checked_sub(2)
            .and_then(|before| match tokens[before].kind {
                Kind::Ordinal(number) => Some(number),
                Kind::Word(word) => parser::ordinal(word),
                _ => None,
            });
        return ordinal.filter(|number| (1..=3).contains(number));
    }
    // "First epistle" with its "of" in the next fragment.
    if end > 1 && letter_word(&tokens[end - 1]) {
        return match tokens[end - 2].kind {
            Kind::Word(word) => parser::ordinal(word),
            Kind::Ordinal(number) => Some(number),
            _ => None,
        }
        .filter(|number| (1..=3).contains(number));
    }
    superscript_ordinal(tokens, end, text).filter(|_| end == 1)
}

/// A fragment ending on "the epistle of" or "in his letter", with no number.
/// "He wrote a letter" is left alone, since a letter on its own says little.
pub(super) fn trailing_unnumbered(tokens: &[Token<'_>], end: usize) -> bool {
    if tokens[end..].iter().any(|token| token.kind == Kind::Stop) {
        return false;
    }
    let at = skip_before_name(tokens, end);
    let Some(word) = at.checked_sub(1).filter(|&i| letter_word(&tokens[i])) else {
        return false;
    };
    let ordinal = word.checked_sub(1).is_some_and(|i| match tokens[i].kind {
        Kind::Ordinal(_) => true,
        Kind::Word(word) => parser::ordinal(word).is_some(),
        _ => false,
    });
    let owned = word
        .checked_sub(1)
        .is_some_and(|i| tokens[i].is_any(&["his", "this", "that", "the", "their"]));
    !ordinal && (at < end || owned)
}

/// "Our text is First", then "John 1 9": the held ordinal makes the epistle,
/// since bare "John" would otherwise read as the gospel. Only when the chapter
/// said next exists in that epistle, so "Second" then "John 3:16" stays the
/// gospel (2 John has one chapter).
pub(super) fn held_ordinal_john(
    matches: &mut Vec<BookMatch>,
    tokens: &[Token<'_>],
    ordinal: i32,
    letter: bool,
) {
    if !(0..=3).contains(&ordinal) {
        return;
    }
    let epistle = 61 + ordinal;
    // "the first epistle of" then "of John 4:8" carries its "of" over.
    let lead = tokens
        .iter()
        .enumerate()
        .take_while(|&(at, token)| {
            matches!(token.kind, Kind::Comma | Kind::Colon | Kind::Dash)
                || token.is_any(BEFORE_JOHN)
                || (token.kind == Kind::Stop && at > 0 && tokens[at - 1].is_word("st"))
        })
        .count();
    let Some(first) = tokens.get(lead).filter(|token| token.is_word("john")) else {
        return;
    };
    let chapter = match parser::parse_book_tail(&tokens[lead + 1..], false) {
        Some(Address::Verse {
            chapter: Some(chapter),
            ..
        }) => Some(chapter),
        Some(Address::Chapter { number, .. }) => Some(number),
        _ => None,
    };
    let Some(found) = matches
        .first_mut()
        .filter(|found| found.book_number == 43 && found.start == first.start)
    else {
        return;
    };
    // Said with "epistle", the book is no Gospel even when the chapter fits no epistle.
    if ordinal == 0 || chapter.is_none_or(|chapter| verse_limit(epistle, chapter).is_none()) {
        if letter {
            matches.remove(0);
        }
        return;
    }
    if let Some(info) = BOOKS.iter().find(|book| book.number == epistle) {
        found.book_number = epistle;
        found.book_name = info.name;
    }
}

pub(super) fn family_match(
    tokens: &[Token<'_>],
    ordinal: Option<i32>,
    context: Option<i32>,
) -> Option<BookMatch> {
    if ordinal.is_none() && context.is_none() && !tokens.iter().any(letter_word) {
        return None;
    }
    if let Some(found) = possessive_letter(tokens) {
        return Some(found);
    }
    for (index, token) in tokens.iter().enumerate() {
        let Some((_, members)) = FAMILY_NAMES
            .iter()
            .find(|(family, _)| token.is_word(family))
        else {
            continue;
        };
        let Some(next) = tokens.get(index + 1) else {
            continue;
        };
        if !next.is_number() && !parser::chapter_word(next) {
            continue;
        }
        // "the second letter to the Corinthians" says its own number.
        let number = epistle_ordinal(tokens, index)
            .or(ordinal)
            .and_then(|value| usize::try_from(value - 1).ok())
            .and_then(|index| members.get(index).copied())
            .or_else(|| context.filter(|book| members.contains(book)))?;
        let info = BOOKS.iter().find(|book| book.number == number)?;
        return Some(BookMatch {
            book_number: number,
            book_name: info.name,
            start: token.start,
            end: token.end,
            distance: 0,
        });
    }
    None
}

/// "Peter's second letter 1:3": the letter is the book, so the match spans
/// "Peter's second letter" and the numbers follow it.
fn possessive_letter(tokens: &[Token<'_>]) -> Option<BookMatch> {
    tokens.windows(4).find_map(|run| {
        let Kind::Word(owner) = run[0].kind else {
            return None;
        };
        let base = owner
            .strip_suffix("'s")
            .or_else(|| owner.strip_suffix("’s"))?;
        let first = if base.eq_ignore_ascii_case("peter") {
            60
        } else if base.eq_ignore_ascii_case("john") {
            62
        } else {
            return None;
        };
        let Kind::Word(spoken) = run[1].kind else {
            return None;
        };
        let number = parser::ordinal(spoken).filter(|&value| value <= 2 || first == 62)?;
        if !letter_word(&run[2]) || !(run[3].is_number() || parser::chapter_word(&run[3])) {
            return None;
        }
        let book = first + number - 1;
        let info = BOOKS.iter().find(|info| info.number == book)?;
        Some(BookMatch {
            book_number: book,
            book_name: info.name,
            start: run[0].start,
            end: run[2].end,
            distance: 0,
        })
    })
}
