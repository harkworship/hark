//! Chapters and verses said in order: "the eighth chapter and the first verse".

use super::address::chapter_word;
use super::numbers::ordinal_at_end;
use super::tokens::{pause, tokenize, Kind, Token};

/// Words after "the first verse" that make it a remark: "the first verse I learned", "the first
/// verse in the Bible".
const REMARKS: &[&str] = &[
    "i", "you", "we", "he", "she", "they", "my", "that", "which", "who", "ever", "in",
];

/// Words before "first verse" that make it somebody's own: "My first verse for today".
const OWN: &[&str] = &["a", "my", "our", "your", "his", "her", "their", "its", "this", "that", "every"];

/// The tokens of `text`, with "the eighth chapter" and "the first verse" turned round to read
/// "chapter 8" and "verse 1", as every reader of an address knows them.
pub(crate) fn tokenize_in_order(text: &str) -> Vec<Token<'_>> {
    let mut tokens = tokenize(text);
    let mut at = 0;
    while let Some(found) = tokens[at..].iter().position(|token| token.is_any(&["chapter", "verse"])) {
        let word = at + found;
        at = word + 1;
        let Some((number, start)) = ordinal_before(&tokens[..word], text) else {
            continue;
        };
        // "The eighth chapter of Romans" is read by what stands before the name, and "the second
        // chapter of my life" is no chapter of a book.
        let remark = tokens.get(word + 1).is_some_and(|next| {
            next.is_any(REMARKS) || chapter_word(&tokens[word]) && next.is_word("of")
        });
        if remark {
            continue;
        }
        let kind = tokens[word].kind;
        tokens[word].kind = Kind::Number(number);
        tokens[start] = Token { kind, start: tokens[start].start, end: tokens[word - 1].end };
        tokens.drain(start + 1..word);
        at = start + 2;
    }
    tokens
}

/// The order `before` ends on, and where it starts with its "the".
fn ordinal_before(before: &[Token<'_>], text: &str) -> Option<(i32, usize)> {
    let (number, first) = ordinal_at_end(before, text)?;
    let start = first - usize::from(before[..first].last().is_some_and(|token| token.is_word("the")));
    let the = start < first;
    let Some((lead, earlier)) = before[..start].split_last() else {
        return the.then_some((number, start));
    };
    // "The second and third verse" and "the third to the twelfth verse" are more than one.
    let another = lead.is_any(&["and", "or", "to", "through"]) && ordinal_at_end(earlier, text).is_some();
    // "My first verse" is no place in the book, and "Second verse, everybody" opens a song's.
    let leads = the
        || pause(lead) && lead.kind != Kind::Stop
        || lead.is_number()
        || lead.is_any(&["and", "from", "to", "at", "read"])
        || text[lead.start..].starts_with(char::is_uppercase) && !lead.is_any(OWN);
    (leads && !another).then_some((number, start))
}
