//! Spots spoken hymn and song references in live STT fragments. No database.
//!
//! [`SongSpotter`] recognizes two kinds of spoken reference. It leans hard
//! toward precision, because a false positive ends up on the congregation's
//! screen. The target is zero false positives.
//!
//! - Hymn numbers, as in "hymn 250", "hymn number two hundred fifty", or
//!   "our opening hymn is 86". These need an explicit hymn word and a number
//!   that ends cleanly. Colloquial pairs like "hymn two fifty" are dropped.
//! - Cued titles, as in "let's sing How Great Thou Art". A title candidate
//!   only exists in a short window after a singing cue. Bare title-like words
//!   are never emitted.
//!
//! ## Holding a hymn word across fragments
//!
//! Preachers often say "open to hymn", pause, and then say the number. After a
//! hymn word with no number, the spotter holds a pending state for up to
//! [`PENDING_HYMN_TTL`]. If the next fragment is basically just a number, it
//! emits `HymnNumber` and clears the hold. "Just a number" means optional
//! [`NUMBER_FILLER_WORDS`] followed by one spoken or digit number in 1..=999,
//! with the clean-run and unit-noun checks applied.
//!
//! The hold clears when any of these happen:
//! - A number completes it. The spotter emits and clears.
//! - The TTL runs out. Each `spot` call checks this lazily.
//! - A new fragment has its own hymn word. The same-fragment path runs first.
//!   If it also finds no number, the hold re-arms with the new timestamp
//!   because the preacher is still getting to the number.
//! - A fragment with real non-number content arrives. The spotter tries it as
//!   a title candidate and then clears the hold either way.
//!
//! ## Titles that complete a hold
//!
//! When the hold is armed and the next fragment is not a clean number, the
//! spotter tries the fragment as a title before clearing the hold. The armed
//! hold stands in for a singing cue, and the resolver uses the same bands as
//! the cue path (exact 0.92, overlap 0.72). The rules:
//!
//! - Strip leading fillers first: `["all", "let", "us", "let's", "everyone",
//!   "and", "then"]`. A live transcript had "all sing a new song to the Lord".
//!   Stripping happens before the word-count cap.
//! - After stripping, the fragment must have at most 8 words. Anything longer
//!   is conversation, like "and we will continue our study of the budget
//!   report today". The singing-cue path caps at 6, but this path captures a
//!   whole utterance instead of a clause after a cue, so it gets 8.
//! - The usual title rules apply. No digits, trailing stopwords stripped, at
//!   least 4 characters.
//! - A clean number always wins. If the fragment is one, the title path never
//!   runs.
//! - The hold clears after one attempt.
//!
//! ## "him" and "hem" after a cue verb
//!
//! Deepgram writes "him" or "hem" for "hymn" about half the time, even with
//! keyterm boosting. In a service, "open to him 51" can only mean one thing.
//! So "him" and "hem" count as hymn words, but only when a cue verb appears in
//! the 3 tokens right before them.
//!
//! Tokens are the fragment's whitespace-split words, lowercased. The cue verbs
//! are `["open", "turn", "sing", "singing"]`. Examples:
//! - "open to him 51": "open" is 2 tokens before "him", so it counts.
//! - "turn to hem 21": "turn" is 2 tokens before "hem", so it counts.
//! - "let us sing him 40": "sing" is 1 token before "him", so it counts.
//! - "I said to him 50 times": no cue verb in the window, so it doesn't.
//! - "she walked up to him": no cue verb in the window, so it doesn't.
//!
//! ## "human" after a cue verb
//!
//! Deepgram sometimes writes "human" for "hymn", as in "open to human three".
//! It uses the same cue-verb window as "him" and "hem", not the stricter "to"
//! rule used for "pm". The plural "humans" is excluded. It never shows up in
//! worship cues and would match sentences like "humans are mortal beings".
//!
//! The app layer resolves results against the hymnal database.
//!
//! To stay safe on multibyte text, every slice uses ASCII-anchored offsets from
//! [`find_ascii_ci_word`](crate::direct::detector) or whitespace splits, never
//! byte positions taken from a `to_lowercase()` copy. A regression test below
//! covers this.

use std::time::{Duration, Instant};

use crate::direct::detector::find_ascii_ci_word;
use crate::direct::parser::{consume_number_at, parse_spoken_number, tokenize, Token};

/// A spoken reference to a hymn or song. The app layer resolves it against
/// the hymnal database.
#[derive(Debug, Clone, PartialEq)]
pub enum SongQuery {
    /// "hymn 250", "hymn number two hundred fifty", "our opening hymn is 86"
    HymnNumber { number: i32, snippet: String },
    /// A candidate song title spoken after a singing cue.
    Title(TitleCandidate),
}

#[derive(Debug, Clone, PartialEq)]
pub struct TitleCandidate {
    /// Up to 6 words captured after the cue, in their original casing.
    pub text: String,
    /// Always true for now, since candidates only come after a singing cue.
    pub cued: bool,
    pub snippet: String,
}

/// Words that announce a hymn number. The number path needs one of these,
/// because a bare number like "point number two" is never a hymn number.
// TODO: "let's sing number N" and "we'll sing number N" are common, but they
// emit nothing because the number path needs a literal hymn word. Revisit once
// there are captured transcripts to test against.
const HYMN_WORDS: &[&str] = &["hymn", "hymnal"];

/// Cue verbs that let "him", "hem", or "human" stand in for "hymn". One must
/// appear within [`HIM_HEM_CUE_WINDOW`] tokens before the homophone, as in
/// "open to him 51", "sing him 40", or "open to human three".
const HIM_HEM_CUE_VERBS: &[&str] = &["open", "turn", "sing", "singing"];

/// How many tokens before "him", "hem", or "human" to search for a cue verb.
const HIM_HEM_CUE_WINDOW: usize = 3;

// Deepgram also writes "pm" for "hymn". That one gets a stricter rule, see
// `pm_is_licensed`.

/// Filler words allowed between the hymn word and the number, so "hymn number
/// 250" and "our opening hymn is 86" both work.
const NUMBER_FILLER_WORDS: &[&str] = &["number", "no", "is"];

/// Max filler words between the hymn word and the number.
const NUMBER_FILLER_SKIP_MAX: usize = 2;

/// Phrases that announce a song title. Title candidates only come from the
/// short window after one of these.
const SINGING_CUE_PHRASES: &[&str] = &[
    "let's sing",
    "let us sing",
    "we'll sing",
    "we will sing",
    "join me in singing",
    "join us in singing",
    "sing with me",
    "we stand and sing",
    "stand and sing",
    "our opening hymn",
    "our closing hymn",
    "the opening hymn",
    "the closing hymn",
];

/// Leading filler stripped from a captured title, so "our opening hymn is
/// Amazing Grace" gives "Amazing Grace". If a number follows instead, the
/// number path has already claimed it (see [`SongSpotter::spot`]).
const TITLE_LEADING_FILLER: &[&str] = &["is", "number"];

/// Trailing stopwords stripped from a captured title, so "let's sing Blessed
/// Assurance together" gives "Blessed Assurance".
const TITLE_TRAILING_STOPWORDS: &[&str] = &[
    "together", "now", "today", "again", "please", "with", "me", "us", "everyone",
];

/// Word cap for a title that completes a pending hold. It counts the whole
/// fragment after stripping [`PENDING_TITLE_LEADING_FILLERS`]. The cue path
/// caps at 6, but here the fragment is a whole utterance rather than a clause
/// after a cue, so it gets 8. Past 8 words it's conversation.
///
/// Fillers come off before the cap, so "all sing a new song to the Lord" (8
/// words) counts as 7. That lets real titles through without raising the cap.
const PENDING_TITLE_MAX_WORDS: usize = 8;

/// Leading words stripped before trying a fragment as a pending-hold title.
/// People say these before the title starts. A live transcript had "all sing
/// a new song to the Lord", where "all" is not part of the title. Stripping
/// happens before the word cap.
const PENDING_TITLE_LEADING_FILLERS: &[&str] =
    &["all", "let", "us", "let's", "everyone", "and", "then"];

/// Nouns that make a number a quantity instead of a hymn number, as in "this
/// hymn is 200 years old". Lowercase, to match the tokenizer.
const POST_NUMBER_UNIT_NOUNS: &[&str] = &[
    "year", "years", "percent", "people", "person", "time", "times",
    "day", "days", "week", "weeks", "month", "months", "minute", "minutes",
    "hour", "hours", "dollar", "dollars", "member", "members", "verse", "verses",
];

/// Allowed hymn number range. The SDA hymnal ends near 700. A cap of 999
/// leaves room and still rejects years and large counts.
const HYMN_NUMBER_MIN: i32 = 1;
const HYMN_NUMBER_MAX: i32 = 999;

/// Max words in a cued title candidate.
const TITLE_MAX_WORDS: usize = 6;

/// Minimum length of a title candidate, in characters.
const TITLE_MIN_CHARS: usize = 4;

/// Punctuation that ends a title window.
const TITLE_STOP_PUNCT: &[char] = &['.', '!', '?', ';'];

/// Max snippet length in characters, to keep logs and UI short.
const SNIPPET_MAX_CHARS: usize = 80;

/// How long a pending hymn hold lasts. After this, a bare number no longer
/// completes the reference.
pub const PENDING_HYMN_TTL: Duration = Duration::from_secs(20);

/// Kept between fragments when a hymn word had no number after it.
#[derive(Debug)]
struct PendingHymn {
    armed_at: Instant,
    /// Snippet of the fragment that armed the hold, for logs and UI.
    snippet: String,
}

pub struct SongSpotter {
    /// Set when an earlier fragment had a hymn word and no number. The module
    /// docs list what clears it.
    pending: Option<PendingHymn>,
}

impl SongSpotter {
    #[must_use]
    pub fn new() -> Self {
        SongSpotter { pending: None }
    }

    /// Spots hymn numbers and cued titles in one fragment.
    ///
    /// Numbers win. If the fragment yields any `HymnNumber`, its title
    /// candidates are dropped. Otherwise "our opening hymn is 86" would also
    /// produce the junk title "is 86".
    pub fn spot(&mut self, text: &str) -> Vec<SongQuery> {
        self.spot_at(text, Instant::now())
    }

    /// Same as [`Self::spot`] with the arrival time passed in, so tests don't
    /// need `thread::sleep`.
    pub fn spot_at(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        if let Some(ref p) = self.pending {
            if now.duration_since(p.armed_at) >= PENDING_HYMN_TTL {
                self.pending = None;
            }
        }

        let hymn_positions = find_all_hymn_positions(text);
        let has_hymn_word = !hymn_positions.is_empty();

        if has_hymn_word {
            let numbers = spot_hymn_numbers_with_positions(text, &hymn_positions);
            if !numbers.is_empty() {
                self.pending = None;
                let titles = spot_titles(text);
                if !titles.is_empty() && numbers.is_empty() {
                    return dedup_preserving_order(titles);
                }
                return dedup_preserving_order(numbers);
            }
            // Hymn word but no number, so arm or re-arm the hold.
            self.pending = Some(PendingHymn {
                armed_at: now,
                snippet: snippet_window(text),
            });
            // A singing cue can still appear in the same fragment.
            return dedup_preserving_order(spot_titles(text));
        }

        // No hymn word here. If a hold is armed, try to complete it with a
        // number first and then with a title.
        if let Some(ref pending) = self.pending {
            let pending_snippet = pending.snippet.clone();

            if let Some(number) = try_complete_pending_number(text) {
                self.pending = None;
                return vec![SongQuery::HymnNumber {
                    number,
                    snippet: pending_snippet,
                }];
            }

            // Not a clean number, so try it as a title. The armed hold counts
            // as the cue. The hold clears whether or not this works.
            self.pending = None;
            if let Some(title) = try_pending_title(text) {
                return vec![SongQuery::Title(TitleCandidate {
                    text: title,
                    cued: true,
                    snippet: pending_snippet,
                })];
            }
        }

        dedup_preserving_order(spot_titles(text))
    }
}

impl Default for SongSpotter {
    fn default() -> Self {
        Self::new()
    }
}

/// Drops exact duplicates and keeps first-seen order. Cue phrases can contain
/// each other, like "we stand and sing" and "stand and sing", which would emit
/// the same title twice. The lists hold a few items, so a linear scan beats
/// deriving `Hash` or `Ord` on [`SongQuery`].
fn dedup_preserving_order(queries: Vec<SongQuery>) -> Vec<SongQuery> {
    let mut out: Vec<SongQuery> = Vec::with_capacity(queries.len());
    for q in queries {
        if !out.contains(&q) {
            out.push(q);
        }
    }
    out
}

/// Byte offsets just past each hymn word in `text`, sorted and deduplicated.
/// Includes "him", "hem", "human", and "pm" when a cue licenses them. The
/// caller tries to read a number at each offset.
fn find_all_hymn_positions(text: &str) -> Vec<usize> {
    let mut positions: Vec<usize> = Vec::new();

    for hymn_word in HYMN_WORDS {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], hymn_word) {
            let pos = from + rel;
            let after = pos + hymn_word.len();
            positions.push(after);
            from = after;
        }
    }

    for homophone in ["him", "hem"] {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], homophone) {
            let pos = from + rel;
            let after = pos + homophone.len();
            if him_hem_is_licensed(text, pos) {
                positions.push(after);
            }
            from = after;
        }
    }

    // "human" uses the same cue rule as "him", not the stricter "pm" rule.
    {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], "human") {
            let pos = from + rel;
            let after = pos + "human".len();
            // Skip "humans". `after` is an ASCII offset, so slicing is safe.
            let next_char = text[after..].chars().next();
            let is_plural = next_char.is_some_and(|c| c == 's' || c == 'S');
            if !is_plural && him_hem_is_licensed(text, pos) {
                positions.push(after);
            }
            from = after;
        }
    }

    {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], "pm") {
            let pos = from + rel;
            let after = pos + "pm".len();
            if pm_is_licensed(text, pos) {
                positions.push(after);
            }
            from = after;
        }
    }

    positions.sort_unstable();
    positions.dedup();
    positions
}

/// True when one of the [`HIM_HEM_CUE_WINDOW`] tokens before byte `pos` is in
/// [`HIM_HEM_CUE_VERBS`]. Used for "him", "hem", and "human".
fn him_hem_is_licensed(text: &str, pos: usize) -> bool {
    // `pos` is an ASCII offset, so it is a valid char boundary.
    let before = &text[..pos];
    let tokens_before: Vec<&str> = before.split_whitespace().collect();
    let window_start = tokens_before.len().saturating_sub(HIM_HEM_CUE_WINDOW);
    tokens_before[window_start..]
        .iter()
        .any(|t| {
            let lower = t.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase();
            HIM_HEM_CUE_VERBS.contains(&lower.as_str())
        })
}

/// True when "pm" at byte `pos` should count as "hymn". This is stricter than
/// the "him" rule. The token right before "pm" must be "to", and a cue verb
/// must appear within [`HIM_HEM_CUE_WINDOW`] tokens. "open to pm 43" passes.
/// "doors open at 3 pm" fails because "3" comes before "pm".
fn pm_is_licensed(text: &str, pos: usize) -> bool {
    // `pos` is an ASCII offset, so it is a valid char boundary.
    let before = &text[..pos];
    let tokens_before: Vec<&str> = before.split_whitespace().collect();

    // Check "to" first because it's cheaper.
    let last_token = tokens_before
        .last()
        .map(|t| t.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase());
    if last_token.as_deref() != Some("to") {
        return false;
    }

    let window_start = tokens_before.len().saturating_sub(HIM_HEM_CUE_WINDOW);
    tokens_before[window_start..]
        .iter()
        .any(|t| {
            let lower = t.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase();
            HIM_HEM_CUE_VERBS.contains(&lower.as_str())
        })
}

/// Tries to read a cleanly ending number after each hymn word offset in
/// `positions`.
fn spot_hymn_numbers_with_positions(text: &str, positions: &[usize]) -> Vec<SongQuery> {
    let mut out = Vec::new();
    for &after in positions {
        // `after` is an ASCII offset, so it is a valid char boundary.
        if let Some(number) = hymn_number_after(&text[after..]) {
            out.push(SongQuery::HymnNumber {
                number,
                snippet: snippet_window(text),
            });
        }
    }
    out
}

/// Tries to complete a pending hold from a fragment that should be just a
/// number. It uses the same rules as [`hymn_number_after`] on the whole
/// fragment.
fn try_complete_pending_number(text: &str) -> Option<i32> {
    hymn_number_after(text)
}

/// Tries a fragment as a title after a pending hold failed to get a number.
/// The hold counts as the cue.
///
/// The steps, in order:
/// 1. Collect words up to sentence punctuation.
/// 2. Strip leading [`PENDING_TITLE_LEADING_FILLERS`].
/// 3. Reject more than [`PENDING_TITLE_MAX_WORDS`] words as conversation.
/// 4. Reject any digit, or a fragment made only of spoken numbers. Those
///    belong to the number path.
/// 5. Require at least [`TITLE_MIN_CHARS`] characters.
///
/// This skips trailing-stopword stripping on purpose. The cue path needs it
/// for "let's sing Amazing Grace together". Here the fragment is a whole
/// utterance, and trailing words are often part of the title. SDA #3 is "God
/// Himself Is With Us", where "with" and "us" are real title words.
fn try_pending_title(text: &str) -> Option<String> {
    let mut words: Vec<&str> = Vec::new();
    for raw in text.split_whitespace() {
        if raw.ends_with(TITLE_STOP_PUNCT) {
            let trimmed = raw.trim_end_matches(TITLE_STOP_PUNCT);
            if !trimmed.is_empty() {
                words.push(trimmed);
            }
            break;
        }
        words.push(raw);
    }

    while let Some(first) = words.first() {
        if PENDING_TITLE_LEADING_FILLERS.contains(&first.to_ascii_lowercase().as_str()) {
            words.remove(0);
        } else {
            break;
        }
    }

    if words.len() > PENDING_TITLE_MAX_WORDS {
        return None;
    }

    if words.is_empty() {
        return None;
    }

    if title_is_numeric(&words) {
        return None;
    }

    let joined = words.join(" ");
    if joined.chars().count() < TITLE_MIN_CHARS {
        return None;
    }

    Some(joined)
}

/// Reads a hymn number from the text after a hymn word, or from a whole
/// fragment when completing a hold. Skips up to two filler words, then reads a
/// number. Returns it only if it's in range and nothing number-like follows.
/// A trailing number means a colloquial pair like "hymn two fifty".
fn hymn_number_after(after_hymn: &str) -> Option<i32> {
    let tokens = tokenize(after_hymn);

    let mut start = 0;
    while start < tokens.len() && start < NUMBER_FILLER_SKIP_MAX {
        match &tokens[start] {
            Token::Word(w) if NUMBER_FILLER_WORDS.contains(&w.as_str()) => start += 1,
            _ => break,
        }
    }

    let (number, next_idx) = consume_number_at(&tokens, start)?;
    if !(HYMN_NUMBER_MIN..=HYMN_NUMBER_MAX).contains(&number) {
        return None;
    }
    // Another number right after means we only read part of a colloquial
    // pair. "hymn two fifty" reads 2 and leaves "fifty". Drop it.
    if run_continues(&tokens, next_idx) {
        return None;
    }
    // A unit noun after the number means it was a quantity, not a hymn
    // reference ("this hymn is 200 years old", "sang that hymn 5 times").
    if let Some(Token::Word(word)) = tokens.get(next_idx) {
        if POST_NUMBER_UNIT_NOUNS.contains(&word.as_str()) {
            return None;
        }
    }
    Some(number)
}

/// True when the token at `idx` is a digit or a word `parse_spoken_number`
/// knows, meaning it would extend the number just read.
fn run_continues(tokens: &[Token], idx: usize) -> bool {
    match tokens.get(idx) {
        Some(Token::Number(_)) => true,
        Some(Token::Word(w)) => parse_spoken_number(w).is_some(),
        _ => false,
    }
}

/// Emits a title candidate for each singing cue whose following words pass
/// [`title_after_cue`].
fn spot_titles(text: &str) -> Vec<SongQuery> {
    let mut out = Vec::new();
    for cue in SINGING_CUE_PHRASES {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], cue) {
            let pos = from + rel;
            let after = pos + cue.len();
            // `after` is an ASCII offset, so it's a valid char boundary.
            if let Some(title) = title_after_cue(&text[after..]) {
                out.push(SongQuery::Title(TitleCandidate {
                    text: title,
                    cued: true,
                    snippet: snippet_window(text),
                }));
            }
            from = after;
        }
    }
    out
}

/// Takes up to [`TITLE_MAX_WORDS`] words after a cue in their original
/// casing, stopping at the first word that ends a sentence. Trims leading
/// filler and trailing stopwords, then returns the title if it passes the
/// checks.
fn title_after_cue(after_cue: &str) -> Option<String> {
    // A word ending in stop punctuation is kept, minus the punctuation, and
    // ends the window.
    let mut words: Vec<&str> = Vec::new();
    for raw in after_cue.split_whitespace() {
        if raw.ends_with(TITLE_STOP_PUNCT) {
            let trimmed = raw.trim_end_matches(TITLE_STOP_PUNCT);
            if !trimmed.is_empty() {
                words.push(trimmed);
            }
            break;
        }
        words.push(raw);
        if words.len() >= TITLE_MAX_WORDS {
            break;
        }
    }

    while let Some(first) = words.first() {
        if TITLE_LEADING_FILLER.contains(&first.to_ascii_lowercase().as_str()) {
            words.remove(0);
        } else {
            break;
        }
    }
    while let Some(last) = words.last() {
        if TITLE_TRAILING_STOPWORDS.contains(&last.to_ascii_lowercase().as_str()) {
            words.pop();
        } else {
            break;
        }
    }

    if words.is_empty() {
        return None;
    }
    // A number after a cue belongs to the number path, and "let's sing one
    // two three" is junk.
    if title_is_numeric(&words) {
        return None;
    }

    let text = words.join(" ");
    if text.chars().count() < TITLE_MIN_CHARS {
        return None;
    }
    Some(text)
}

/// True when the words contain a digit or are all spoken numbers. Neither is
/// a real title.
fn title_is_numeric(words: &[&str]) -> bool {
    let has_digit = words
        .iter()
        .any(|w| w.chars().any(|c| c.is_ascii_digit()));
    if has_digit {
        return true;
    }
    words
        .iter()
        .all(|w| parse_spoken_number(&w.to_ascii_lowercase()).is_some())
}

/// The trimmed fragment cut to [`SNIPPET_MAX_CHARS`] characters, for logs
/// and UI. Cuts on char boundaries.
fn snippet_window(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= SNIPPET_MAX_CHARS {
        return trimmed.to_string();
    }
    trimmed.chars().take(SNIPPET_MAX_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Spots one fragment with a fresh spotter.
    fn spot(text: &str) -> Vec<SongQuery> {
        SongSpotter::new().spot(text)
    }

    #[test]
    fn multibyte_cue_does_not_panic_and_captures() {
        // ASCII-anchored offsets must keep slicing valid past multibyte text.
        let out = spot("ñññ let's sing Amazing Grace");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Amazing Grace".to_string(),
                cued: true,
                snippet: "ñññ let's sing Amazing Grace".to_string(),
            })]
        );
    }

    #[test]
    fn suppression_number_wins_over_title() {
        // "our opening hymn" is a cue and "hymn ... 86" is a number. Only the
        // number should come out, not a junk "is 86" title.
        let out = spot("our opening hymn is 86");
        assert_eq!(out.len(), 1);
        let SongQuery::HymnNumber { number, .. } = &out[0] else {
            panic!("expected HymnNumber, got {:?}", out[0]);
        };
        assert_eq!(*number, 86);
        assert!(
            !out.iter().any(|q| matches!(q, SongQuery::Title(_))),
            "no title candidate may survive when a number is present"
        );
    }

    #[test]
    fn dirty_run_pair_dropped() {
        // Reads 2, then sees "fifty", so nothing is emitted.
        assert_eq!(spot("hymn two fifty"), Vec::new());
    }

    #[test]
    fn punctuation_stops_title_window() {
        let out = spot("let's sing Amazing Grace. Then we pray");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Amazing Grace".to_string(),
                cued: true,
                snippet: "let's sing Amazing Grace. Then we pray".to_string(),
            })]
        );
    }

    #[test]
    fn six_word_cap_on_title() {
        // No stop punctuation or trailing stopword in the first six words.
        let out = spot("let's sing the old rugged cross of calvary mountain high");
        let SongQuery::Title(t) = &out[0] else {
            panic!("expected Title, got {:?}", out[0]);
        };
        assert_eq!(t.text, "the old rugged cross of calvary");
        assert_eq!(t.text.split(' ').count(), 6);
    }

    #[test]
    fn snippet_is_char_boundary_safe_when_capped() {
        // A long multibyte fragment must not panic when the snippet is capped.
        let long = format!("let's sing {}", "é".repeat(200));
        let out = SongSpotter::new().spot(&long);
        // The title is one long word of "é" characters, which passes.
        assert!(matches!(out.first(), Some(SongQuery::Title(_))));
        if let Some(SongQuery::Title(t)) = out.first() {
            assert!(t.snippet.chars().count() <= SNIPPET_MAX_CHARS);
        }
    }

    #[test]
    fn overlapping_cues_do_not_double_emit() {
        // "we stand and sing" and "stand and sing" both match; one title only.
        let out = spot("we stand and sing Holy Holy Holy");
        assert_eq!(
            out,
            vec![SongQuery::Title(TitleCandidate {
                text: "Holy Holy Holy".to_string(),
                cued: true,
                snippet: "we stand and sing Holy Holy Holy".to_string(),
            })]
        );
    }

    #[test]
    fn hymnal_word_also_triggers_number() {
        let out = spot("from the hymnal 415");
        assert_eq!(out.len(), 1);
        assert!(matches!(out[0], SongQuery::HymnNumber { number: 415, .. }));
    }

    // Holding a hymn word across fragments.

    #[test]
    fn pending_hold_completes_on_next_fragment() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("please open to hymn", t0);
        assert_eq!(f0, vec![], "no number yet");
        assert!(s.pending.is_some(), "pending should be armed");
        let f1 = s.spot_at("43", t0 + Duration::from_secs(2));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 43,
                snippet: "please open to hymn".to_string(),
            }]
        );
        assert!(s.pending.is_none(), "pending should be disarmed after completion");
    }

    #[test]
    fn pending_hold_with_spoken_number() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("our opening hymn is", t0);
        assert_eq!(f0, vec![]);
        let f1 = s.spot_at("number two hundred and fifty", t0 + Duration::from_secs(3));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 250,
                snippet: "our opening hymn is".to_string(),
            }]
        );
    }

    #[test]
    fn pending_hold_ttl_expiry_fires_nothing() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please open to hymn", t0);
        assert!(s.pending.is_some());
        let expired = t0 + PENDING_HYMN_TTL + Duration::from_secs(1);
        let result = s.spot_at("43", expired);
        assert_eq!(result, vec![], "TTL expired, so no hymn number is emitted");
        assert!(s.pending.is_none());
    }

    #[test]
    fn pending_hold_within_ttl_fires() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please open to hymn", t0);
        // 19 seconds is inside the 20 second TTL.
        let result = s.spot_at("43", t0 + Duration::from_secs(19));
        assert_eq!(
            result,
            vec![SongQuery::HymnNumber {
                number: 43,
                snippet: "please open to hymn".to_string(),
            }]
        );
    }

    #[test]
    fn pending_hold_disarmed_by_unit_noun() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("we talked about the hymn", t0);
        assert!(s.pending.is_some());
        let result = s.spot_at("43 people came forward", t0 + Duration::from_secs(1));
        assert_eq!(result, vec![], "unit noun must reject completion");
        assert!(s.pending.is_none(), "disarmed after failed completion");
    }

    #[test]
    fn pending_hold_not_armed_without_hymn_word() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open the door", t0);
        assert!(s.pending.is_none(), "no hymn word, so pending must not arm");
        let result = s.spot_at("43", t0 + Duration::from_secs(1));
        assert_eq!(result, vec![], "no pending hold, so a bare number is ignored");
    }

    #[test]
    fn pending_hold_rearmed_on_new_hymn_word() {
        // A second hymn word with no number re-arms the hold with a new
        // timestamp, so the snippet comes from the second fragment.
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open to hymn", t0);
        s.spot_at("what a beautiful hymn", t0 + Duration::from_secs(1));
        assert!(s.pending.is_some());
        let result = s.spot_at("86", t0 + Duration::from_secs(2));
        assert_eq!(
            result[0],
            SongQuery::HymnNumber {
                number: 86,
                snippet: "what a beautiful hymn".to_string(),
            }
        );
    }

    // "him" and "hem" after a cue verb.

    #[test]
    fn open_to_him_is_licensed() {
        let out = spot("let us open to him 51");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 51,
                snippet: "let us open to him 51".to_string(),
            }]
        );
    }

    #[test]
    fn turn_to_hem_is_licensed() {
        let out = spot("turn to hem 21");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 21,
                snippet: "turn to hem 21".to_string(),
            }]
        );
    }

    #[test]
    fn sing_him_is_licensed() {
        let out = spot("let us sing him 40");
        assert_eq!(
            out,
            vec![SongQuery::HymnNumber {
                number: 40,
                snippet: "let us sing him 40".to_string(),
            }]
        );
    }

    #[test]
    fn unlicensed_him_with_unit_noun_rejected() {
        // No cue verb, and "times" is a unit noun.
        let out = spot("I said to him 50 times");
        assert_eq!(out, vec![], "unlicensed him + unit noun must produce nothing");
    }

    #[test]
    fn unlicensed_him_with_number_rejected() {
        let out = spot("I gave it to him 20 dollars");
        assert_eq!(out, vec![]);
    }

    #[test]
    fn him_without_cue_verb_in_window_rejected() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("she walked up to him", t0);
        assert_eq!(f0, vec![]);
        assert!(s.pending.is_none(), "unlicensed him must not arm pending");
        let f1 = s.spot_at("40", t0 + Duration::from_secs(1));
        assert_eq!(f1, vec![]);
    }

    #[test]
    fn sing_to_him_a_new_song_no_number() {
        // "sing" licenses "him", but no number follows.
        let out = spot("sing to him a new song");
        assert_eq!(out, vec![]);
    }

    #[test]
    fn cue_licensed_him_then_pending_number() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        let f0 = s.spot_at("open to him", t0);
        assert_eq!(f0, vec![]);
        assert!(s.pending.is_some(), "licensed him must arm pending");
        let f1 = s.spot_at("51", t0 + Duration::from_secs(2));
        assert_eq!(
            f1,
            vec![SongQuery::HymnNumber {
                number: 51,
                snippet: "open to him".to_string(),
            }]
        );
    }
}
