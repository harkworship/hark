use super::automaton::BookMatch;
use crate::types::VerseRef;

/// What [`try_extract_continuation`] found for an incomplete reference.
#[derive(Debug, Clone, PartialEq)]
pub enum Continuation {
    /// "chapter 3 verse 22"
    ChapterAndVerse(i32, i32),
    /// "chapter 3", still waiting for a verse.
    ChapterOnly(i32),
    /// "verse 22" or a bare "22".
    VerseOnly(i32),
}

/// Parse a reference from the text that follows `book_match`.
///
/// A result with `verse_start` 0 is chapter-only. The detector holds it and
/// waits for a verse to arrive.
pub fn parse_reference(text: &str, book_match: &BookMatch) -> Option<VerseRef> {
    let after = &text[book_match.end..];
    let after_trimmed = after.trim_start();
    let offset = after.len() - after_trimmed.len();
    let _ = offset; // leading whitespace

    let tokens = tokenize(after_trimmed);

    // A bare book name, like "Genesis" on a partial transcript. Return it as
    // chapter-only so the chapter and verse can follow.
    if tokens.is_empty() {
        return Some(VerseRef {
            book_number: book_match.book_number,
            book_name: book_match.book_name.clone(),
            chapter: 1,
            verse_start: 0, // chapter-only
            verse_end: None,
        });
    }

    // "3:16" or "3:16-18"
    if let Some(result) = try_colon_pattern(&tokens, book_match) {
        return Some(result);
    }

    // Mid-speech corrections like "verse 5 sorry chapter 3".
    if let Some(result) = try_correction_pattern(&tokens, book_match) {
        return Some(result);
    }

    // "chapter N verse M"
    if let Some(result) = try_chapter_verse_spoken(&tokens, book_match) {
        return Some(result);
    }

    // "Genesis verse 5" means Genesis 1:5.
    if let Some(result) = try_verse_only_pattern(&tokens, book_match) {
        return Some(result);
    }

    // "32 verse 1"
    if let Some(result) = try_number_verse_pattern(&tokens, book_match) {
        return Some(result);
    }

    // "thirty two verse one"
    if let Some(result) = try_spoken_numbers(&tokens, book_match) {
        return Some(result);
    }

    // "John 3 16". Deepgram often drops the colon.
    if let Some(result) = try_two_numbers(&tokens, book_match) {
        return Some(result);
    }

    // "Genesis 3" is chapter-only and waits for a verse.
    if let Some(chapter) = token_to_number(&tokens[0]) {
        return Some(VerseRef {
            book_number: book_match.book_number,
            book_name: book_match.book_name.clone(),
            chapter,
            verse_start: 0,
            verse_end: None,
        });
    }

    None
}

/// A token from the text after the book name.
///
/// The songs module also uses this to tokenize the text after a hymn word and
/// parse spoken numbers.
#[derive(Debug, Clone)]
pub(crate) enum Token {
    Word(String),
    Number(i32),
    Colon,
    Dash,
}

/// Tokenize text into words, numbers, colons, and dashes.
///
/// Shared with the songs module, see [`Token`].
pub(crate) fn tokenize(text: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();

    while let Some(&ch) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if ch == ':' {
            tokens.push(Token::Colon);
            chars.next();
            continue;
        }
        if ch == '-' || ch == '\u{2013}' || ch == '\u{2014}' {
            tokens.push(Token::Dash);
            chars.next();
            continue;
        }
        if ch.is_ascii_digit() {
            let mut num_str = String::new();
            while let Some(&c) = chars.peek() {
                if c.is_ascii_digit() {
                    num_str.push(c);
                    chars.next();
                } else {
                    break;
                }
            }
            if let Ok(n) = num_str.parse::<i32>() {
                tokens.push(Token::Number(n));
            }
            continue;
        }
        if ch.is_alphabetic() {
            let mut word = String::new();
            while let Some(&c) = chars.peek() {
                if c.is_alphabetic() {
                    word.push(c);
                    chars.next();
                } else {
                    break;
                }
            }
            tokens.push(Token::Word(word.to_lowercase()));
            continue;
        }
        chars.next();
    }

    tokens
}

/// Numeric patterns must start within this many tokens of the book name.
/// "John 3:16" (offset 0) and "Romans, uh, 8:28" (offset 1) are references;
/// "John was there at 5:30" (offset 3) is conversation.
const MAX_NUMERIC_PATTERN_OFFSET: usize = 2;

/// Words that introduce a time or quantity. A number right after one of these
/// is not a chapter, as in "John at 5:30". Entries must be lowercase because
/// the tokenizer lowercases words.
const NON_REFERENCE_PREPOSITIONS: &[&str] =
    &["at", "by", "until", "till", "around", "past", "after", "before", "about"];

/// True when a numeric pattern starting at `number_idx` can be a chapter. It
/// must be close to the book name and not follow a time or quantity word.
fn numeric_pattern_allowed(tokens: &[Token], number_idx: usize) -> bool {
    if number_idx > MAX_NUMERIC_PATTERN_OFFSET {
        return false;
    }
    if number_idx > 0 {
        if let Token::Word(w) = &tokens[number_idx - 1] {
            if NON_REFERENCE_PREPOSITIONS.contains(&w.as_str()) {
                return false;
            }
        }
    }
    true
}

/// Try to parse "N:M" or "N : M" or "N:M-E" patterns.
fn try_colon_pattern(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    // Only look near the book name. A colon later in the sentence is a time.
    // The loop bound already limits the offset. numeric_pattern_allowed checks
    // it again so it works as a full gate on its own.
    for i in 0..tokens.len().min(MAX_NUMERIC_PATTERN_OFFSET + 1) {
        if let Token::Number(chapter) = &tokens[i] {
            if !numeric_pattern_allowed(tokens, i) {
                continue;
            }
            if i + 2 < tokens.len()
                && matches!(&tokens[i + 1], Token::Colon)
            {
                if let Token::Number(verse) = &tokens[i + 2] {
                    let mut verse_end = None;
                    if i + 4 < tokens.len()
                        && matches!(&tokens[i + 3], Token::Dash)
                    {
                        if let Token::Number(end) = &tokens[i + 4] {
                            verse_end = Some(*end);
                        }
                    }
                    return Some(VerseRef {
                        book_number: book_match.book_number,
                        book_name: book_match.book_name.clone(),
                        chapter: *chapter,
                        verse_start: *verse,
                        verse_end,
                    });
                }
            }
            // Keep looking for a colon pattern at the next position.
        }
    }
    None
}

/// Parse a reference where the speaker corrects themselves mid-speech. The
/// value after the correction word wins. Examples:
/// - "verse 5 sorry chapter 3" → chapter 3, verse 5
/// - "verse 5 chapter 3 rather" → chapter 3, verse 5
/// - "chapter 3 verse 5 sorry verse 7" → chapter 3, verse 7
/// - "chapter 3 verse 5 I mean chapter 4 verse 7" → chapter 4, verse 7
fn try_correction_pattern(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    let correction_words = ["sorry", "rather", "meant", "mean"];

    let mut correction_idx = None;
    for (i, token) in tokens.iter().enumerate() {
        if let Token::Word(w) = token {
            if correction_words.contains(&w.as_str()) {
                correction_idx = Some(i);
                break;
            }
        }
    }

    let correction_idx = correction_idx?;

    let mut initial_chapter = None;
    let mut initial_verse = None;

    for i in 0..correction_idx {
        if let Token::Word(w) = &tokens[i] {
            if w == "chapter" {
                if let Some((ch, _)) = consume_number(tokens, i + 1) {
                    initial_chapter = Some(ch);
                }
            } else if w == "verse" || w == "verses" {
                if let Some((v, _)) = consume_number(tokens, i + 1) {
                    initial_verse = Some(v);
                }
            }
        }
    }

    let mut corrected_chapter = None;
    let mut corrected_verse = None;

    for i in (correction_idx + 1)..tokens.len() {
        if let Token::Word(w) = &tokens[i] {
            if w == "chapter" {
                if let Some((ch, _)) = consume_number(tokens, i + 1) {
                    corrected_chapter = Some(ch);
                }
            } else if w == "verse" || w == "verses" {
                if let Some((v, _)) = consume_number(tokens, i + 1) {
                    corrected_verse = Some(v);
                }
            }
        }
    }

    let final_chapter = corrected_chapter.or(initial_chapter);
    let final_verse = corrected_verse.or(initial_verse);

    if final_chapter.is_none() && final_verse.is_none() {
        return None;
    }

    Some(VerseRef {
        book_number: book_match.book_number,
        book_name: book_match.book_name.clone(),
        chapter: final_chapter.unwrap_or(1),
        verse_start: final_verse.unwrap_or(1),
        verse_end: None,
    })
}

/// Parse "chapter N verse M", allowing filler words in between.
/// "chapter six we will be reading from verse 10 to verse 16" gives 6:10-16.
/// "let's go to chapter 3 verse 2 to verse 3" gives 3:2-3.
fn try_chapter_verse_spoken(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    for i in 0..tokens.len() {
        if let Token::Word(w) = &tokens[i] {
            if w == "chapter" {
                if let Some((chapter, next_idx)) = consume_number(tokens, i + 1) {
                    // Look up to 15 tokens ahead for "verse", enough for
                    // phrases like "let's go to chapter 3 verse 2 to verse 3"
                    let scan_limit = (next_idx + 15).min(tokens.len());
                    for j in next_idx..scan_limit {
                        if let Token::Word(vw) = &tokens[j] {
                            if vw == "verse" || vw == "verses" {
                                if let Some((verse, verse_next)) =
                                    consume_number(tokens, j + 1)
                                {
                                    let verse_end = scan_verse_end(tokens, verse_next);
                                    return Some(VerseRef {
                                        book_number: book_match.book_number,
                                        book_name: book_match.book_name.clone(),
                                        chapter,
                                        verse_start: verse,
                                        verse_end,
                                    });
                                }
                            }
                        }
                    }
                    // No verse keyword, so "Genesis chapter 3" is chapter-only.
                    return Some(VerseRef {
                        book_number: book_match.book_number,
                        book_name: book_match.book_name.clone(),
                        chapter,
                        verse_start: 0,
                        verse_end: None,
                    });
                } else {
                    // "Genesis chapter" with no number yet is chapter-only.
                    return Some(VerseRef {
                        book_number: book_match.book_number,
                        book_name: book_match.book_name.clone(),
                        chapter: 1,
                        verse_start: 0,
                        verse_end: None,
                    });
                }
            }
        }
    }
    None
}

/// Read the end of a verse range after the verse number, such as
/// "to verse 16", "through 18", "- 20" or "to 16"
fn scan_verse_end(tokens: &[Token], start: usize) -> Option<i32> {
    if start >= tokens.len() {
        return None;
    }
    // "10-16"
    if matches!(&tokens[start], Token::Dash) {
        if let Some((end, _)) = consume_number(tokens, start + 1) {
            return Some(end);
        }
    }
    if let Token::Word(tw) = &tokens[start] {
        if tw == "to" || tw == "through" {
            let next = start + 1;
            if next < tokens.len() {
                // "to verse 16"
                if let Token::Word(vw) = &tokens[next] {
                    if vw == "verse" || vw == "verses" {
                        if let Some((end, _)) = consume_number(tokens, next + 1) {
                            return Some(end);
                        }
                    }
                }
                // "to 16"
                if let Some((end, _)) = consume_number(tokens, next) {
                    return Some(end);
                }
            }
        }
    }
    None
}

/// Parse "verse N" with no chapter before it, which means chapter 1.
/// "Genesis verse 5" gives Genesis 1:5.
fn try_verse_only_pattern(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    for i in 0..tokens.len() {
        if let Token::Word(w) = &tokens[i] {
            if w == "verse" || w == "verses" {
                // Skip this pattern when anything before "verse" could be a
                // chapter. That covers "3 verse 1", "Romans 8 and verse 28",
                // "thirty two verse one" and an earlier "chapter" keyword.
                let has_chapter_before = if i > 0 {
                    tokens[0..i].iter().any(|t| {
                        match t {
                            Token::Number(_) => true,
                            Token::Word(w) => w == "chapter" || parse_spoken_number(w).is_some(),
                            _ => false,
                        }
                    })
                } else {
                    false
                };

                if !has_chapter_before {
                    if let Some((verse, _)) = consume_number(tokens, i + 1) {
                        return Some(VerseRef {
                            book_number: book_match.book_number,
                            book_name: book_match.book_name.clone(),
                            chapter: 1,
                            verse_start: verse,
                            verse_end: None,
                        });
                    } else {
                        // "Genesis verse" with no number yet gives Genesis 1:1.
                        return Some(VerseRef {
                            book_number: book_match.book_number,
                            book_name: book_match.book_name.clone(),
                            chapter: 1,
                            verse_start: 1,
                            verse_end: None,
                        });
                    }
                }
            }
        }
    }
    None
}

/// Parse "N verse M", allowing filler words before "verse" as in
/// "6 and we read verse 10"
fn try_number_verse_pattern(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    for i in 0..tokens.len().min(MAX_NUMERIC_PATTERN_OFFSET + 1) {
        if !numeric_pattern_allowed(tokens, i) {
            continue;
        }
        if let Some((chapter, next_idx)) = consume_number_at(tokens, i) {
            let scan_limit = (next_idx + 10).min(tokens.len());
            for j in next_idx..scan_limit {
                if let Token::Word(w) = &tokens[j] {
                    if w == "verse" || w == "verses" {
                        if let Some((verse, verse_next)) = consume_number(tokens, j + 1) {
                            let verse_end = scan_verse_end(tokens, verse_next);
                            return Some(VerseRef {
                                book_number: book_match.book_number,
                                book_name: book_match.book_name.clone(),
                                chapter,
                                verse_start: verse,
                                verse_end,
                            });
                        }
                    }
                }
            }
        }
    }
    None
}

/// Parse spoken numbers like "thirty two verse one".
fn try_spoken_numbers(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    if let Some((chapter, next_idx)) = consume_number(tokens, 0) {
        if next_idx < tokens.len() {
            if let Token::Word(w) = &tokens[next_idx] {
                if w == "verse" || w == "verses" {
                    if let Some((verse, verse_next)) = consume_number(tokens, next_idx + 1) {
                        let mut verse_end = None;
                        if verse_next < tokens.len() {
                            if matches!(&tokens[verse_next], Token::Dash) {
                                if let Some((end, _)) = consume_number(tokens, verse_next + 1) {
                                    verse_end = Some(end);
                                }
                            }
                            if let Token::Word(tw) = &tokens[verse_next] {
                                if tw == "through" || tw == "to" {
                                    if let Some((end, _)) = consume_number(tokens, verse_next + 1) {
                                        verse_end = Some(end);
                                    }
                                }
                            }
                        }
                        return Some(VerseRef {
                            book_number: book_match.book_number,
                            book_name: book_match.book_name.clone(),
                            chapter,
                            verse_start: verse,
                            verse_end,
                        });
                    }
                }
            }
        }
    }
    None
}

/// Parse two numbers in a row as chapter and verse, such as "3 16",
/// "119 105" or "three sixteen"
fn try_two_numbers(tokens: &[Token], book_match: &BookMatch) -> Option<VerseRef> {
    if let Some((chapter, next_idx)) = consume_number_at(tokens, 0) {
        if chapter > 0 {
            if let Some((verse, verse_next)) = consume_number_at(tokens, next_idx) {
                if verse > 0 {
                    // Ranges like "3 16-18" or "3 16 through 18"
                    let mut verse_end = None;
                    if verse_next < tokens.len() {
                        if matches!(&tokens[verse_next], Token::Dash) {
                            if let Some((end, _)) = consume_number(tokens, verse_next + 1) {
                                verse_end = Some(end);
                            }
                        }
                        if let Token::Word(tw) = &tokens[verse_next] {
                            if tw == "through" || tw == "to" {
                                if let Some((end, _)) = consume_number(tokens, verse_next + 1) {
                                    verse_end = Some(end);
                                }
                            }
                        }
                    }
                    return Some(VerseRef {
                        book_number: book_match.book_number,
                        book_name: book_match.book_name.clone(),
                        chapter,
                        verse_start: verse,
                        verse_end,
                    });
                }
            }
        }
    }
    None
}

/// A digit token or a single spoken number word.
fn token_to_number(token: &Token) -> Option<i32> {
    match token {
        Token::Number(n) => Some(*n),
        Token::Word(w) => parse_spoken_number(w),
        _ => None,
    }
}

/// Bounds-checked [`consume_number_at`].
fn consume_number(tokens: &[Token], start: usize) -> Option<(i32, usize)> {
    if start >= tokens.len() {
        return None;
    }
    consume_number_at(tokens, start)
}

/// Read a number starting at token `start` and return it with the index of
/// the next token. Handles digits and spoken compounds like "thirty two" and
/// "one hundred fifty".
///
/// Shared with the songs module, see [`Token`].
pub(crate) fn consume_number_at(tokens: &[Token], start: usize) -> Option<(i32, usize)> {
    if start >= tokens.len() {
        return None;
    }

    if let Token::Number(n) = &tokens[start] {
        return Some((*n, start + 1));
    }

    if let Token::Word(w) = &tokens[start] {
        if let Some(n) = parse_spoken_number(w) {
            // A leading "hundred" is taken as 100 on its own.
            if w == "hundred" {
                return Some((n, start + 1));
            }

            // A tens word like "thirty" can take a ones word after it.
            if n >= 20 && n % 10 == 0 && start + 1 < tokens.len() {
                if let Token::Word(next_w) = &tokens[start + 1] {
                    if let Some(ones) = parse_spoken_number(next_w) {
                        if (1..=9).contains(&ones) {
                            let combined = n + ones;
                            if start + 2 < tokens.len() {
                                if let Token::Word(hw) = &tokens[start + 2] {
                                    if hw == "hundred" {
                                        // "thirty two hundred" is rare. Ignore the "hundred".
                                        return Some((combined, start + 2));
                                    }
                                }
                            }
                            return Some((combined, start + 2));
                        }
                    }
                }
            }

            // "one hundred", "two hundred and five", and so on.
            if (1..=9).contains(&n) && start + 1 < tokens.len() {
                if let Token::Word(next_w) = &tokens[start + 1] {
                    if next_w == "hundred" {
                        let base = n * 100;
                        if start + 2 < tokens.len() {
                            if let Token::Word(w2) = &tokens[start + 2] {
                                let skip = usize::from(w2 == "and");
                                if let Some((rest, rest_idx)) =
                                    consume_number_at(tokens, start + 2 + skip)
                                {
                                    if rest < 100 {
                                        return Some((base + rest, rest_idx));
                                    }
                                }
                            }
                            if let Token::Number(n2) = &tokens[start + 2] {
                                if *n2 < 100 {
                                    return Some((base + n2, start + 3));
                                }
                            }
                        }
                        return Some((base, start + 2));
                    }
                }
            }

            return Some((n, start + 1));
        }
    }

    None
}

/// Convert one spoken number word to an integer. Covers "zero" through
/// "twenty", the tens up to "ninety", and "hundred".
pub fn parse_spoken_number(word: &str) -> Option<i32> {
    match word.to_lowercase().as_str() {
        "zero" => Some(0),
        "one" => Some(1),
        "two" => Some(2),
        "three" => Some(3),
        "four" => Some(4),
        "five" => Some(5),
        "six" => Some(6),
        "seven" => Some(7),
        "eight" => Some(8),
        "nine" => Some(9),
        "ten" => Some(10),
        "eleven" => Some(11),
        "twelve" => Some(12),
        "thirteen" => Some(13),
        "fourteen" => Some(14),
        "fifteen" => Some(15),
        "sixteen" => Some(16),
        "seventeen" => Some(17),
        "eighteen" => Some(18),
        "nineteen" => Some(19),
        "twenty" => Some(20),
        "thirty" => Some(30),
        "forty" => Some(40),
        "fifty" => Some(50),
        "sixty" => Some(60),
        "seventy" => Some(70),
        "eighty" => Some(80),
        "ninety" => Some(90),
        "hundred" => Some(100),
        _ => None,
    }
}

/// Look for the chapter or verse that completes a reference from an earlier
/// STT segment. That segment had a book name and maybe a chapter.
///
/// Set `is_book_only` when the pending reference only has the default
/// chapter 1. A bare leading number is then read as the chapter, not the verse.
pub fn try_extract_continuation(text: &str, is_book_only: bool) -> Option<Continuation> {
    let lower = text.to_lowercase();
    let trimmed = lower.trim();
    let tokens = tokenize(trimmed);

    if tokens.is_empty() {
        return None;
    }

    // "chapter N [... verse M]"
    for i in 0..tokens.len() {
        if let Token::Word(w) = &tokens[i] {
            if w == "chapter" {
                if let Some((chapter, next_idx)) = consume_number(&tokens, i + 1) {
                    if chapter <= 0 {
                        continue;
                    }
                    let scan_limit = (next_idx + 15).min(tokens.len());
                    for j in next_idx..scan_limit {
                        if let Token::Word(vw) = &tokens[j] {
                            if vw == "verse" || vw == "verses" {
                                if let Some((verse, _)) = consume_number(&tokens, j + 1) {
                                    if verse > 0 && verse <= 176 {
                                        return Some(Continuation::ChapterAndVerse(
                                            chapter, verse,
                                        ));
                                    }
                                }
                            }
                        }
                    }
                    return Some(Continuation::ChapterOnly(chapter));
                }
            }
        }
    }

    // "verse N" anywhere in the text. A number right before "verse", as in
    // "11 verse seven" or "thirty two verse seven", is the chapter. This covers
    // a fragment like "<ch> verse <v>" arriving while the book is pending.
    for i in 0..tokens.len() {
        if let Token::Word(w) = &tokens[i] {
            if w == "verse" || w == "verses" {
                if let Some((verse, _)) = consume_number(&tokens, i + 1) {
                    if verse > 0 && verse <= 176 {
                        // Find a number whose tokens end exactly at "verse".
                        let leading_chapter = (0..i).find_map(|start| {
                            consume_number_at(&tokens, start)
                                .filter(|&(ch, end)| end == i && ch > 0)
                                .map(|(ch, _)| ch)
                        });
                        if let Some(chapter) = leading_chapter {
                            return Some(Continuation::ChapterAndVerse(chapter, verse));
                        }
                        return Some(Continuation::VerseOnly(verse));
                    }
                }
            }
        }
    }

    // A bare number at the start.
    if let Some((num, _)) = consume_number_at(&tokens, 0) {
        if num > 0 && num <= 176 {
            if is_book_only {
                // After "Acts", a bare "3" is the chapter.
                return Some(Continuation::ChapterOnly(num));
            }
            // After "Acts 3", a bare "22" is the verse.
            return Some(Continuation::VerseOnly(num));
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::direct::automaton::BookMatch;

    fn make_book_match(name: &str, number: i32, end: usize) -> BookMatch {
        BookMatch {
            book_number: number,
            book_name: name.to_string(),
            start: 0,
            end,
            distance: 0,
        }
    }

    #[test]
    fn test_colon_reference() {
        let bm = make_book_match("John", 43, 4);
        let text = "John 3:16 says something";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 16);
        assert!(result.verse_end.is_none());
    }

    #[test]
    fn test_colon_range() {
        let bm = make_book_match("Romans", 45, 6);
        let text = "Romans 8:28-30 is powerful";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 8);
        assert_eq!(result.verse_start, 28);
        assert_eq!(result.verse_end, Some(30));
    }

    #[test]
    fn test_spoken_chapter_verse() {
        let bm = make_book_match("Psalms", 19, 5);
        let text = "Psalm thirty two verse one now says";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 32);
        assert_eq!(result.verse_start, 1);
    }

    #[test]
    fn test_chapter_only() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis 3 is about the fall";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 0);
    }

    #[test]
    fn test_chapter_verse_keywords() {
        let bm = make_book_match("Isaiah", 23, 6);
        let text = "Isaiah chapter 53 verse 5";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 53);
        assert_eq!(result.verse_start, 5);
    }

    #[test]
    fn test_two_numbers_space_separated() {
        let bm = make_book_match("John", 43, 4);
        let text = "John 3 16 for God so loved";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 16);
    }

    #[test]
    fn test_two_numbers_genesis() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis 1 1 in the beginning";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 1);
    }

    #[test]
    fn test_two_numbers_large() {
        let bm = make_book_match("Psalms", 19, 5);
        let text = "Psalm 119 105 thy word is a lamp";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 119);
        assert_eq!(result.verse_start, 105);
    }

    #[test]
    fn test_spoken_number_parser() {
        assert_eq!(parse_spoken_number("one"), Some(1));
        assert_eq!(parse_spoken_number("twenty"), Some(20));
        assert_eq!(parse_spoken_number("thirty"), Some(30));
        assert_eq!(parse_spoken_number("hundred"), Some(100));
        assert_eq!(parse_spoken_number("dog"), None);
    }

    #[test]
    fn test_chapter_verse_with_filler_words() {
        let bm = make_book_match("Ephesians", 49, 10);
        let text = "Ephesians chapter six we will be reading from verse 10 to verse 16";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 6);
        assert_eq!(result.verse_start, 10);
        assert_eq!(result.verse_end, Some(16));
    }

    #[test]
    fn test_chapter_verse_with_and_filler() {
        let bm = make_book_match("John", 43, 4);
        let text = "John chapter three and I want us to look at verse sixteen";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 16);
    }

    #[test]
    fn test_chapter_verse_range_to() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis chapter one verse one to verse five";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 1);
        assert_eq!(result.verse_end, Some(5));
    }

    #[test]
    fn test_number_verse_with_filler() {
        let bm = make_book_match("Romans", 45, 6);
        let text = "Romans 8 and let's look at verse 28";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 8);
        assert_eq!(result.verse_start, 28);
    }

    #[test]
    fn test_lets_go_to_with_range() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis let's go to chapter 3 verse 2 to verse 3";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 2);
        assert_eq!(result.verse_end, Some(3));
    }

    #[test]
    fn test_genesis_without_chapter_keyword() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis 3 verse 2 to verse 3";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 2);
        assert_eq!(result.verse_end, Some(3));
    }

    #[test]
    fn test_book_only_is_chapter_only() {
        // A bare book name is chapter-only.
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 0); // chapter-only
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_book_chapter_is_chapter_only() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis chapter 3";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 0); // chapter-only
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_book_number_incomplete() {
        // Genesis 5:0 stays pending so a later "verse 16" can complete it.
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis 5";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 5);
        assert_eq!(result.verse_start, 0);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_book_verse_defaults_to_chapter_1() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis verse 10";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 10);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_john_only_is_chapter_only() {
        let bm = make_book_match("John", 43, 4);
        let text = "John";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 0); // chapter-only
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_romans_chapter_8_is_chapter_only() {
        let bm = make_book_match("Romans", 45, 6);
        let text = "Romans chapter 8";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 8);
        assert_eq!(result.verse_start, 0); // chapter-only
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_psalms_verse_23_defaults_to_chapter_1() {
        let bm = make_book_match("Psalms", 19, 6);
        let text = "Psalms verse 23";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 23);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_verse_then_chapter() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis verse 5 sorry chapter 3";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 5);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_verse_then_chapter_rather() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis verse 5 chapter 3 rather";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 5);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_full_reference() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis chapter 3 verse 5 sorry chapter 3 verse 7";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 7);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_chapter_change() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis chapter 3 verse 5 I mean chapter 4 verse 7";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 4);
        assert_eq!(result.verse_start, 7);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_verse_only() {
        let bm = make_book_match("John", 43, 4);
        let text = "John chapter 3 verse 16 sorry verse 17";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 3);
        assert_eq!(result.verse_start, 17);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_correction_chapter_only() {
        let bm = make_book_match("Romans", 45, 6);
        let text = "Romans chapter 8 sorry chapter 12";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 12);
        assert_eq!(result.verse_start, 1);
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_incomplete_chapter_keyword() {
        let bm = make_book_match("Genesis", 1, 7);
        let text = "Genesis chapter";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 0); // chapter-only
        assert_eq!(result.verse_end, None);
    }

    #[test]
    fn test_incomplete_verse_keyword() {
        let bm = make_book_match("John", 43, 4);
        let text = "John verse";
        let result = parse_reference(text, &bm).unwrap();
        assert_eq!(result.chapter, 1);
        assert_eq!(result.verse_start, 1);
        assert_eq!(result.verse_end, None);
    }

    // try_extract_continuation

    #[test]
    fn test_continuation_chapter_and_verse() {
        assert_eq!(
            try_extract_continuation("chapter 3 verse 22", false),
            Some(Continuation::ChapterAndVerse(3, 22))
        );
        assert_eq!(
            try_extract_continuation("chapter three and I'm reading from verse twenty two", false),
            Some(Continuation::ChapterAndVerse(3, 22))
        );
    }

    #[test]
    fn test_continuation_chapter_only() {
        assert_eq!(
            try_extract_continuation("chapter three, and I'm reading from verse", false),
            Some(Continuation::ChapterOnly(3))
        );
        assert_eq!(
            try_extract_continuation("chapter 5", false),
            Some(Continuation::ChapterOnly(5))
        );
    }

    #[test]
    fn test_continuation_verse_anywhere() {
        assert_eq!(
            try_extract_continuation("and I'm reading from verse 22", false),
            Some(Continuation::VerseOnly(22))
        );
        assert_eq!(
            try_extract_continuation("verse sixteen", false),
            Some(Continuation::VerseOnly(16))
        );
    }

    #[test]
    fn test_continuation_bare_number_book_only() {
        assert_eq!(
            try_extract_continuation("3", true),
            Some(Continuation::ChapterOnly(3))
        );
        assert_eq!(
            try_extract_continuation("three", true),
            Some(Continuation::ChapterOnly(3))
        );
    }

    #[test]
    fn test_continuation_bare_number_with_chapter() {
        assert_eq!(
            try_extract_continuation("22", false),
            Some(Continuation::VerseOnly(22))
        );
        assert_eq!(
            try_extract_continuation("22. Acts three for Moses", false),
            Some(Continuation::VerseOnly(22))
        );
    }

    #[test]
    fn test_continuation_no_match() {
        assert_eq!(try_extract_continuation("the weather is nice", false), None);
        assert_eq!(
            try_extract_continuation("something unrelated here", false),
            None
        );
    }

    #[test]
    fn test_colon_far_from_book_rejected() {
        let bm = make_book_match("John", 43, 4);
        assert!(parse_reference("John was there at 5:30 in the evening", &bm).is_none());
    }

    #[test]
    fn test_colon_after_time_preposition_rejected() {
        let bm = make_book_match("John", 43, 4);
        assert!(parse_reference("John at 5:30 will lead the prayer", &bm).is_none());
    }

    #[test]
    fn test_colon_immediately_after_book_still_works() {
        let bm = make_book_match("John", 43, 4);
        let r = parse_reference("John 3:16 says", &bm).unwrap();
        assert_eq!((r.chapter, r.verse_start), (3, 16));
    }
}
