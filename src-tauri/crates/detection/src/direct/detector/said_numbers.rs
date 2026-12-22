//! How the numbers after a book are said, and whether they name a chapter at all.

use crate::direct::parser::{self, Kind, Token};
use crate::direct::verse_limits::verse_limit;

/// "song 3, verse 2" and "ushers numbers 1, 2 and 3" are talk. Said in
/// lowercase these words are the books only after a cue or in the
/// "Numbers 6:24" form, and never after singing. A sentence capital doesn't
/// count as a cue, but it isn't talk either: the caller makes it a card.
pub(super) fn plain_word_is_talk(
    book: i32,
    mention: &str,
    (licensed, cue, sentence_cap): (bool, bool, bool),
    (tail, sung): (&[Token<'_>], bool),
) -> bool {
    let plain = match book {
        22 => mention.eq_ignore_ascii_case("song") || mention == "songs",
        4 => mention.eq_ignore_ascii_case("numbers") && mention.starts_with(char::is_lowercase),
        _ => false,
    };
    let no_cue = !(licensed || has_colon_form(tail) || sentence_cap);
    plain && (no_cue || (book == 22 && sung && !cue))
}

/// "6:24" or "six colon twenty four" straight after the name.
pub(super) fn has_colon_form(tail: &[Token<'_>]) -> bool {
    let mut words = tail.iter().skip_while(|token| token.kind == Kind::Comma);
    words.next().is_some_and(Token::is_number)
        && words
            .next()
            .is_some_and(|token| token.kind == Kind::Colon || token.is_word("colon"))
}

/// "6:33" right after the name, with minutes no clock would give: "6:30" may be a time.
pub(super) fn verse_said(tail: &[Token<'_>]) -> bool {
    matches!(tail, [chapter, colon, verse, ..]
        if chapter.is_number()
            && colon.kind == Kind::Colon
            && matches!(verse.kind, Kind::Number(minutes) if minutes % 5 != 0))
}

/// A count of verses ends the sentence: "Psalm 1, blessed is the man, six verses."
pub(super) fn verse_count(tail: &[Token<'_>]) -> bool {
    let sentence = tail
        .iter()
        .position(|token| token.kind == Kind::Stop)
        .unwrap_or(tail.len());
    matches!(&tail[..sentence], [.., count, verses] if count.is_number() && verses.is_word("verses"))
}

/// A few words and a comma or colon before the book, as a heading: "Night watch,".
pub(super) fn short_lead(sentence: &str) -> bool {
    let lead = sentence.trim_end();
    lead.ends_with([',', ':'])
        && lead.split_whitespace().count() <= 4
        && !lead.chars().any(|letter| letter.is_ascii_digit())
}

/// "Mathew 18 20." ends on two numbers, as a chapter and verse do, and is not a time.
pub(super) fn pair_said(tail: &[Token<'_>]) -> bool {
    let comma = usize::from(tail.get(1).is_some_and(|token| token.kind == Kind::Comma));
    let (Some(Kind::Number(chapter)), Some(Kind::Number(verse))) = (
        tail.first().map(|token| token.kind),
        tail.get(1 + comma).map(|token| token.kind),
    ) else {
        return false;
    };
    tail.get(2 + comma)
        .is_none_or(|token| token.kind == Kind::Stop)
        && !parser::clock_like(chapter, verse)
}

/// A chapter that is no chapter of `book`, said as 3 or 4 digits, read as the chapter and verse
/// run together: "828" is 8:28 in Romans. Only when exactly one split is a real verse.
pub(super) fn split_digits(
    book: i32,
    number: i32,
    tail: &[Token<'_>],
    text: &str,
) -> Option<(i32, i32)> {
    if verse_limit(book, number).is_some() {
        return None;
    }
    let token = tail.iter().find(|token| token.kind != Kind::Comma)?;
    let digits = text.get(token.start..token.end)?;
    let whole = token.kind == Kind::Number(number)
        && (3..=4).contains(&digits.len())
        && digits.bytes().all(|byte| byte.is_ascii_digit());
    if !whole {
        return None;
    }
    let mut readings = (1..digits.len()).filter_map(|at| {
        let (chapter, verse) = digits.split_at(at);
        let (chapter, verse) = (chapter.parse().ok()?, verse.parse().ok()?);
        let real = !digits[at..].starts_with('0')
            && verse >= 1
            && verse_limit(book, chapter).is_some_and(|top| verse <= top);
        real.then_some((chapter, verse))
    });
    let only = readings.next()?;
    readings.next().is_none().then_some(only)
}
