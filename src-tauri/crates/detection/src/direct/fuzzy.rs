use super::automaton::BookMatch;
use super::books::{BOOKS, FAMILY_NAMES};
use super::parser::{chapter_word, ordinal, verse_word, Kind, Token};

pub(super) fn find_book(
    text: &str,
    tokens: &[Token<'_>],
    context_book: Option<i32>,
) -> Option<BookMatch> {
    for (index, token) in tokens.iter().enumerate() {
        if !(token.is_number() || chapter_word(token) || verse_word(token)) {
            continue;
        }
        let mut before = index;
        while before > 0 && tokens[before - 1].kind == Kind::Comma {
            before -= 1;
        }
        let Some(last) = before.checked_sub(1).and_then(|index| tokens.get(index)) else {
            continue;
        };
        let Kind::Word(word) = last.kind else {
            continue;
        };
        if last.is_number() || chapter_word(last) || verse_word(last) {
            continue;
        }
        if FAMILY_NAMES
            .iter()
            .any(|(family, _)| word.eq_ignore_ascii_case(family))
        {
            continue;
        }

        // "Second Corinthian 5:17": an ordinal said as a word, read as the book's number.
        let said = before.checked_sub(2).and_then(|index| match tokens[index].kind {
            Kind::Word(word) => ordinal(word).map(|number| (index, number)),
            _ => None,
        });
        if let Some((index, number)) = said {
            let name = format!("{number} {}", &text[tokens[before - 1].start..last.end]);
            if let Some((book_number, book_name, distance)) = closest(&name, context_book) {
                return Some(BookMatch {
                    book_number,
                    book_name,
                    start: tokens[index].start,
                    end: last.end,
                    distance,
                });
            }
        }
        let starts = [
            before
                .checked_sub(2)
                .filter(|&index| matches!(tokens[index].kind, Kind::Number(_) | Kind::Ordinal(_))),
            Some(before - 1),
        ];
        for start in starts.into_iter().flatten() {
            let start = tokens[start].start;
            if let Some((book_number, book_name, distance)) =
                closest(&text[start..last.end], context_book)
            {
                return Some(BookMatch {
                    book_number,
                    book_name,
                    start,
                    end: last.end,
                    distance,
                });
            }
        }
    }
    None
}

fn closest(candidate: &str, context_book: Option<i32>) -> Option<(i32, &'static str, usize)> {
    if !(3..=24).contains(&candidate.len()) || !candidate.is_ascii() {
        return None;
    }
    let numbered = candidate.as_bytes()[0].is_ascii_digit();
    let mut best = None;
    let mut distance = usize::MAX;
    let mut tied = false;
    for book in BOOKS {
        let name = book.name;
        if name.as_bytes()[0].is_ascii_digit() != numbered {
            continue;
        }
        // Two letters off a short name is everyday talk: "those two" is no Hosea, "that month 3" no
        // Jonah, and "a generation, 3" is three off Revelation.
        let limit = match name.len() {
            ..=6 => 1,
            7..=10 => 2,
            _ => 3,
        };
        let threshold = limit.min(distance);
        if candidate.len().abs_diff(name.len()) > threshold {
            continue;
        }
        let edits = edit_distance(candidate.as_bytes(), name.as_bytes(), threshold);
        if edits == 0 {
            return None;
        }
        if edits > threshold {
            continue;
        }
        if edits < distance || Some(book.number) == context_book {
            best = Some((book.number, name, edits));
            distance = edits;
            tied = false;
        } else if best.is_some_and(|(number, _, _)| Some(number) != context_book) {
            tied = true;
        }
    }
    if tied {
        None
    } else {
        best
    }
}

fn edit_distance(candidate: &[u8], name: &[u8], limit: usize) -> usize {
    let mut row: [usize; 32] = std::array::from_fn(|column| column);
    for (index, left) in candidate.iter().enumerate() {
        let mut diagonal = row[0];
        row[0] = index + 1;
        let mut best = row[0];
        for (column, right) in name.iter().enumerate() {
            let previous = row[column + 1];
            let substitution = diagonal + usize::from(!left.eq_ignore_ascii_case(right));
            row[column + 1] = substitution.min(previous.min(row[column]) + 1);
            best = best.min(row[column + 1]);
            diagonal = previous;
        }
        if best > limit {
            return limit + 1;
        }
    }
    row[name.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::parser::tokenize;

    fn matched(text: &str, context: Option<i32>) -> Option<BookMatch> {
        find_book(text, &tokenize(text), context)
    }

    #[test]
    fn matching_preserves_the_original_transcript_span() {
        let text = "ẞẞẞ Filipians 4:13";
        let found = matched(text, None).unwrap();
        assert_eq!((found.book_name, &text[found.start..found.end]), ("Philippians", "Filipians"));
    }

    #[test]
    fn a_tie_requires_context() {
        assert!(matched("Jon 3 16", None).is_none());
        assert_eq!(matched("Jon 3 16", Some(43)).unwrap().book_name, "John");
    }

    #[test]
    fn an_ordinal_word_numbers_a_misheard_book() {
        let text = "Second Corinthian 5:17";
        let found = matched(text, None).unwrap();
        assert_eq!((found.book_name, &text[found.start..found.end]), ("2 Corinthians", &text[..17]));
        let found = matched("the first Thessalonian 4 16", None).unwrap();
        assert_eq!(found.book_name, "1 Thessalonians");
    }

    #[test]
    fn no_fuzzy_match_without_reference_syntax() {
        assert!(matched("talking about Revelations in the news", None).is_none());
        assert!(matched("Corinthians 13 4", None).is_none());
    }
}
