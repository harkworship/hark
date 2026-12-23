//! What the preacher says to move the reading: "verse five", "next chapter", "let's go to
//! chapter 4".

use crate::direct::parser::number_prefix;

/// Finds a verse number in phrases like "let's go to verse five", "give me
/// verse 4", or a single bare number like "3." or "five".
///
/// Returns `None` for two numbers like "5 2" or "five two".
/// `check_chapter_command` reads those as chapter 5 verse 2.
pub(super) fn extract_verse_number(text: &str) -> Option<i32> {
    for keyword in &["verse ", "verses "] {
        if let Some(pos) = text.find(keyword) {
            let rest = &text[pos + keyword.len()..];
            return parse_number_token(rest);
        }
    }

    // "first N" only counts as the whole fragment.
    let text = text.strip_prefix("first ").unwrap_or(text);

    // A bare number counts only on its own, as in "Five." Numbers that start
    // a sentence ("One thing alone...") are not commands. Two numbers, like
    // "5 2", are left to check_chapter_command as chapter and verse.
    let (number, rest) = parse_number_and_rest(text)?;
    rest.trim_matches(|c: char| !c.is_alphanumeric())
        .is_empty()
        .then_some(number)
        .filter(|number| (1..=176).contains(number))
}

/// The words of a short spoken command, without punctuation or leading
/// fillers like "okay" and "now", and without a trailing "please".
pub(super) fn command_words(text: &str) -> String {
    const FILLERS: &[&str] = &["okay", "ok", "now", "so", "and", "alright", "then", "right"];
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '\'' { c } else { ' ' })
        .collect();
    let mut words: Vec<&str> = cleaned.split_whitespace().collect();
    while words.first().is_some_and(|w| FILLERS.contains(w)) {
        words.remove(0);
    }
    if words.last() == Some(&"please") {
        words.pop();
    }
    words.join(" ")
}

/// +1 for "next chapter" and -1 for "previous chapter", said on their own
/// or after words like "sorry" or "let's go to the". "We'll read that in
/// the next chapter" is not a command.
pub(super) fn chapter_step(text: &str) -> Option<i32> {
    const LEAD: &[&str] = &[
        "sorry", "okay", "ok", "now", "so", "and", "alright", "then", "right", "let's", "lets",
        "go", "to", "the", "on", "turn", "move", "over",
    ];
    let command = command_words(text);
    let mut words: Vec<&str> = command.split_whitespace().collect();
    while words.first().is_some_and(|w| LEAD.contains(w)) {
        words.remove(0);
    }
    match words.as_slice() {
        ["next", "chapter"] => Some(1),
        ["previous", "chapter"] => Some(-1),
        _ => None,
    }
}

/// Whether the first "chapter N" of `text` asks to go there, as "let's go to chapter 4" and
/// "Chapter 4." do. "In chapter 4 Jesus meets a woman", "remember chapter 2" and "we'll look at
/// chapter 5 next week" only talk of it. `text` is lowercase and `book` is the one being read.
pub(super) fn asks_for_chapter(text: &str, book: &str) -> bool {
    const ORDERS: &[&str] = &[
        "let's", "lets", "let", "turn", "turning", "go", "going", "open", "read", "reading",
        "move", "moving", "look", "looking", "continue", "jump", "skip", "flip", "start", "begin",
        "take", "come", "coming", "back", "over", "follow", "join",
    ];
    /// Words that join an order to its chapter.
    const JOINS: &[&str] = &["to", "at", "from", "into", "with", "please", "now", "whole", "of"];
    /// Words before "we go" and "you go" that make it no order.
    const SUPPOSES: &[&str] = &[
        "if", "when", "whenever", "what", "where", "that", "which", "until", "before", "after",
        "once", "since", "while", "because",
    ];
    const OTHERS: &[&str] = &[
        "he", "she", "they", "it", "i", "who", "have", "had", "has", "was", "were", "been", "already", "just", "never",
        "not", "don't", "didn't", "i've", "we've", "you've",
    ];
    const FILLERS: &[&str] = &[
        "okay", "ok", "now", "so", "and", "alright", "then", "right", "the", "sorry", "please",
        "next", "book", "of", "same", "still",
    ];
    /// What says where the reading is, once the sentence ends on the chapter.
    const PLACES: &[&str] = &[
        "we", "are", "we're", "is", "it's", "this", "in", "from", "our", "your", "reading", "text",
        "bible", "bibles",
    ];
    /// What can follow a chapter that is only named, with no pause: how verses open, and who is
    /// asked to read. "Chapter 9 worries people" is talk.
    const CALL_AFTER: &[&str] = &[
        "now", "then", "the", "in", "when", "after", "for", "but", "therefore", "wherefore", "there",
        "i", "if", "o", "oh", "this", "these", "let", "blessed", "praise", "as", "so", "it", "he",
        "jesus", "paul", "moreover", "behold", "please", "with", "from", "where", "everybody",
        "everyone", "church", "together", "beginning", "starting", "verse", "verses",
    ];
    /// "Let's" and one of these is no order.
    const RECALLS: &[&str] = &["remember", "recall", "forget", "leave", "not", "say", "imagine"];
    const DAYS: &[&str] = &["week", "sunday", "sabbath", "time", "tomorrow", "yesterday", "later", "home", "tonight"];

    let text = text.replace('\u{2019}', "'");
    let Some(at) = text.find("chapter ") else { return false };
    let words = |said: &str| -> Vec<String> {
        said.split(|c: char| !c.is_alphanumeric() && c != '\'')
            .filter(|word| !word.is_empty())
            .map(str::to_string)
            .collect()
    };
    let is = |word: Option<&String>, list: &[&str]| word.is_some_and(|w| list.contains(&w.as_str()));
    let start = text[..at].rfind(['.', '?', '!']).map_or(0, |stop| stop + 1);
    let before = words(&text[start..at]);
    let Some((_, rest)) = parse_number_and_rest(&text[at + "chapter ".len()..]) else {
        return false;
    };
    let clause = rest.find(['.', '?', '!', ',', ';', ':']).unwrap_or(rest.len());
    let after = words(&rest[..clause]);
    if before.iter().any(|word| word == "home") || after.iter().take(3).any(|word| DAYS.contains(&word.as_str())) {
        return false;
    }

    let book = words(&book.to_lowercase());
    let plain = |word: &String| FILLERS.contains(&word.as_str()) || book.contains(word);
    let ends = after.is_empty() && !rest[clause..].starts_with([',', ';', ':']);
    if before.iter().all(|word| plain(word) || ends && PLACES.contains(&word.as_str())) {
        return after.is_empty() || is(after.first(), CALL_AFTER);
    }
    // "Let's hear chapter 4", whatever the verb.
    if let [.., lets, verb] = before.as_slice() {
        if ["let's", "lets", "us"].contains(&lets.as_str()) && before.iter().any(|w| w.starts_with("let")) {
            return !is(Some(verb), RECALLS);
        }
    }

    let Some(order) = before.iter().rposition(|word| ORDERS.contains(&word.as_str())) else {
        return false;
    };
    let nth = |back: usize| order.checked_sub(back).and_then(|i| before.get(i));
    if is(nth(1), OTHERS)
        || is(nth(1), &["we"]) && is(nth(2), SUPPOSES)
        || is(nth(1), &["you"])
            && !is(nth(2), &["can", "could", "will", "would", "may", "please"])
            && !is(before.get(order + 2), &["me"])
        || before[..order].iter().any(|word| ["took", "takes", "used"].contains(&word.as_str()))
    {
        return false;
    }
    let last = before.len() - 1;
    // "Let's continue in chapter 5", where "the story we read in chapter 5" is talk.
    if is(before.get(last), &["in"]) {
        return before.iter().any(|word| ["let's", "lets", "let", "join"].contains(&word.as_str()))
            || is(nth(1), &["we", "we'll", "will", "shall"])
                && is(before.get(order), &["continue", "start", "begin"]);
    }
    order == last || is(before.get(last), JOINS) || before[order + 1..].iter().all(plain)
}

/// Parses a digit or spoken number at the start of `text`. Accepts 1 to 176,
/// the most verses in any chapter.
fn parse_number_token(text: &str) -> Option<i32> {
    number_prefix(text).map(|(number, _)| number).filter(|number| (1..=176).contains(number))
}

/// Reads a chapter and optional verse. "chapter 3" gives `(3, None)`.
/// "chapter 3 verse 5" and "3 verse 5" give `(3, Some(5))`.
pub(super) fn extract_chapter_and_verse(text: &str) -> Option<(i32, Option<i32>)> {
    if let Some(pos) = text.find("chapter ") {
        let rest = &text[pos + "chapter ".len()..];
        log::debug!("[EXTRACT] Found 'chapter', rest: {rest:?}");
        if let Some((chapter, rest_after_chapter)) = parse_number_and_rest(rest) {
            log::debug!("[EXTRACT] Parsed chapter={chapter}, rest_after_chapter: {rest_after_chapter:?}");
            if let Some(verse_pos) = rest_after_chapter.find("verse ") {
                let verse_rest = &rest_after_chapter[verse_pos + "verse ".len()..];
                log::debug!("[EXTRACT] Found 'verse' at pos {verse_pos}, verse_rest: {verse_rest:?}");
                if let Some((verse, _)) = parse_number_and_rest(verse_rest) {
                    log::debug!("[EXTRACT] Parsed verse={verse}");
                    return Some((chapter, Some(verse)));
                }
                log::debug!("[EXTRACT] Failed to parse verse number from: {verse_rest:?}");
            } else {
                log::debug!("[EXTRACT] No 'verse ' keyword found in: {rest_after_chapter:?}");
            }
            return Some((chapter, None));
        }
    }

    // No "chapter" keyword, as in "3 verse 5". "verse" must follow the
    // number straight away, or "1 Corinthians 13 verse 4" reads as 1:4.
    if let Some((chapter, rest_after_number)) = parse_number_and_rest(text) {
        log::debug!("[EXTRACT] Number-first pattern: chapter={chapter}, rest: {rest_after_number:?}");
        let rest = rest_after_number.trim_start_matches(|c: char| c == ',' || c.is_whitespace());
        if let Some(verse_rest) = rest.strip_prefix("verse ") {
            if let Some((verse, _)) = parse_number_and_rest(verse_rest) {
                return Some((chapter, Some(verse)));
            }
        }
    }

    None
}

/// Parses a number at the start of `text` and returns it with the rest of
/// the text.
pub(super) fn parse_number_and_rest(text: &str) -> Option<(i32, &str)> {
    number_prefix(text)
}
