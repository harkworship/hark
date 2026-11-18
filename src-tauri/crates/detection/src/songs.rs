//! Pure, DB-free spotting of spoken hymn/song references in live STT fragments.
//!
//! The [`SongSpotter`] recognizes two shapes of spoken reference, with a
//! precision-first bias (a false positive eventually reaches a congregation's
//! screen, so the bar is zero false positives):
//!
//! - **Hymn numbers** — "hymn 250", "hymn number two hundred fifty",
//!   "our opening hymn is 86". Requires an explicit hymn word and a cleanly
//!   terminated number; colloquial pairs like "hymn two fifty" are dropped.
//! - **Cued titles** — a candidate song title spoken right after a singing cue
//!   ("let's sing How Great Thou Art"). A title candidate exists ONLY inside the
//!   bounded window after a cue; bare title-like words are never emitted.
//!
//! ## Cross-fragment hymn-number hold (Fix 1)
//!
//! A preacher commonly finishes "open to hymn" and then pauses before saying the
//! number. The spotter holds a **pending-hymn state** for up to
//! [`PENDING_HYMN_TTL`] seconds after seeing a hymn word without a number.
//! If a subsequent fragment is *essentially just a number* (optional
//! [`NUMBER_FILLER_WORDS`] leading fillers, then a single spoken/digit number
//! 1..=999, with clean-run and unit-noun guards applied), `HymnNumber` is emitted
//! and the pending state is disarmed.
//!
//! **Disarm conditions** (state is cleared when any of these occur):
//! - A number is successfully completed → emit + disarm.
//! - The pending TTL expires (checked lazily on each `spot` call).
//! - A new fragment itself contains a hymn word → the normal same-fragment path
//!   takes priority; if that also found no number, the state is *re-armed* with
//!   the new timestamp (the preacher is still looking for the number).
//! - A fragment with substantial non-number content arrives (the number was not a
//!   clean run) → try as a title candidate (see below), then disarm either way.
//!
//! ## Pending-hold title completion (Fix 1b)
//!
//! When the pending hold is armed and the completing fragment is NOT a clean
//! number, the fragment is attempted as a **title candidate** before the hold is
//! disarmed. The armed context acts as the cue license (same resolver bands as
//! the singing-cue path: exact 0.92, overlap 0.72). Hygiene:
//!
//! - Leading context fillers stripped first: `["all", "let", "us", "let's",
//!   "everyone", "and", "then"]` (corpus evidence: "all sing a new song to the
//!   Lord"). Stripping is applied before the word-count cap.
//! - The fragment (after filler strip) must be ≤ 8 raw words — longer fragments
//!   are conversation, not a title ("and we will continue our study of the budget
//!   report today" must NOT become a candidate). The cap is 8 (vs. 6 for the
//!   singing-cue path) because the pending path captures a full independent
//!   utterance, not a clause after an already-seen cue phrase.
//! - Existing title hygiene applied: no-digits rule, trailing-stopword strip,
//!   minimum 4 characters.
//! - Number completion keeps PRIORITY: if the fragment IS a clean number, number
//!   wins and the title path is never attempted.
//! - The hold is disarmed after the attempt either way (one shot).
//!
//! ## Cue-licensed "him"/"hem" (Fix 2)
//!
//! Deepgram systematically writes "him"/"hem" for "hymn" about half the time even
//! with keyterm boosting. In worship context "open to him 51" is unambiguous. The
//! words "him" and "hem" count as hymn words **only** when licensed by a cue verb
//! within the 3 tokens immediately preceding them.
//!
//! **Cue-verb window:** tokens are the whitespace-split words of the fragment
//! lowercased. The window looks at up to 3 tokens *before* the "him"/"hem" token.
//! Cue verbs: `["open", "turn", "sing", "singing"]`. Examples:
//! - "open to him 51" → "open" is 2 tokens before "him" ✓
//! - "turn to hem 21" → "turn" is 2 tokens before "hem" ✓
//! - "let us sing him 40" → "sing" is 1 token before "him" ✓
//! - "I said to him 50 times" → no cue verb in window → unlicensed ✗
//! - "she walked up to him" → "walked" is 4+ tokens before "him" → outside window ✗
//!
//! ## Cue-licensed "human" (Fix 5)
//!
//! Deepgram writes "human" for "hymn" in some acoustic contexts ("open to human
//! three"). Licensed by the same cue-verb window as "him"/"hem" (NOT the stricter
//! to-prefix rule used for "pm"): `["open", "turn", "sing", "singing"]` within 3
//! tokens before "human". The word "humans" (plural) is intentionally excluded —
//! it does not appear in worship cue patterns and would cause false positives
//! ("humans are mortal beings").
//!
//! Resolution against the hymnal database happens in the app layer — this
//! module is intentionally stateless and database-free.
//!
//! Multibyte safety: every slice goes through ASCII-anchored offsets returned by
//! [`find_ascii_ci_word`](crate::direct::detector) or through whitespace splits,
//! never through byte positions of a `to_lowercase()` copy. See the multibyte
//! regression test below.

use std::time::{Duration, Instant};

use crate::direct::detector::find_ascii_ci_word;
use crate::direct::parser::{consume_number_at, parse_spoken_number, tokenize, Token};

/// A spotted spoken reference to a hymn or song. DB-free — resolution
/// against the hymnal database happens in the app layer.
#[derive(Debug, Clone, PartialEq)]
pub enum SongQuery {
    /// "hymn 250", "hymn number two hundred fifty", "our opening hymn is 86"
    HymnNumber { number: i32, snippet: String },
    /// A candidate song title spoken after a singing cue.
    Title(TitleCandidate),
}

#[derive(Debug, Clone, PartialEq)]
pub struct TitleCandidate {
    /// Verbatim words (original casing) captured after the cue, ≤6 words.
    pub text: String,
    /// Always true in v1 — candidates exist only after a singing cue.
    pub cued: bool,
    pub snippet: String,
}

/// Words that signal an upcoming hymn NUMBER. The number path requires one of
/// these — a bare number is never a hymn number ("point number two").
// TODO(song-detection): "let's sing number N" / "we'll sing number N" is a
// common phrasing that currently emits nothing — the number path requires a
// literal hymn/hymnal word. Revisit with transcript-capture corpus evidence.
const HYMN_WORDS: &[&str] = &["hymn", "hymnal"];

/// Cue verbs that license "him"/"hem"/"human" as a hymn-word homophone
/// (Fix 2 / Fix 5). Must appear within [`HIM_HEM_CUE_WINDOW`] tokens BEFORE
/// the homophone token. Examples: "open to him 51" (open 2 before), "sing him
/// 40" (sing 1 before), "open to human three" (open 2 before).
const HIM_HEM_CUE_VERBS: &[&str] = &["open", "turn", "sing", "singing"];

/// How many tokens before "him"/"hem"/"human" we search for a cue verb.
const HIM_HEM_CUE_WINDOW: usize = 3;

// "pm" is a Deepgram homophone for "hymn" (Fix 3).
// Stricter than him/hem: the cue-verb rule must pass AND the token immediately
// before "pm" must be "to" ("open to pm 43" ✓; "doors open at 3 pm" ✗).
// See `pm_is_licensed` for the implementation.

/// Filler words skipped (up to two) between the hymn word and the number, so
/// "hymn number 250" and "our opening hymn is 86" both reach the number.
const NUMBER_FILLER_WORDS: &[&str] = &["number", "no", "is"];

/// How many leading filler words may sit between the hymn word and the number.
const NUMBER_FILLER_SKIP_MAX: usize = 2;

/// Phrases that signal an upcoming song title. A title candidate exists
/// ONLY in the bounded window after one of these.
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

/// Leading filler stripped from a captured title ("our opening hymn is Amazing
/// Grace" → "Amazing Grace"). If a NUMBER follows instead, the number path
/// already claimed it (see suppression in [`SongSpotter::spot`]).
const TITLE_LEADING_FILLER: &[&str] = &["is", "number"];

/// Trailing stopwords stripped from a captured title ("let's sing Blessed
/// Assurance together" → "Blessed Assurance").
const TITLE_TRAILING_STOPWORDS: &[&str] = &[
    "together", "now", "today", "again", "please", "with", "me", "us", "everyone",
];

/// Word-count cap for a pending-hold title candidate (the whole arriving
/// fragment, counted AFTER stripping [`PENDING_TITLE_LEADING_FILLERS`]).
/// Cap is 8 — one slot more than the singing-cue path's 6-word cap — because
/// the pending path captures a full independent utterance rather than a clause
/// that starts immediately after an already-seen cue phrase. Beyond 8 words
/// the fragment is conversation, not a song title.
///
/// Design note: leading fillers are stripped BEFORE applying this cap so that
/// "all sing a new song to the Lord" (8 raw words) passes as 7 after "all" is
/// dropped, giving the title a fair chance without a too-generous raw cap.
const PENDING_TITLE_MAX_WORDS: usize = 8;

/// Leading filler words stripped from a fragment that is being attempted as a
/// pending-hold title candidate. These are discourse/stance words the
/// congregation hears before the actual title begins. Corpus evidence:
/// "all sing a new song to the Lord" (observed live — "all" is a congregational
/// starter, not part of the title). Stripping applied before the word-count cap.
const PENDING_TITLE_LEADING_FILLERS: &[&str] =
    &["all", "let", "us", "let's", "everyone", "and", "then"];

/// Nouns that mark a consumed number as a quantity/age/count, not a hymn
/// number ("this hymn is 200 years old"). Lowercase; the tokenizer
/// lowercases words.
const POST_NUMBER_UNIT_NOUNS: &[&str] = &[
    "year", "years", "percent", "people", "person", "time", "times",
    "day", "days", "week", "weeks", "month", "months", "minute", "minutes",
    "hour", "hours", "dollar", "dollars", "member", "members", "verse", "verses",
];

/// Lowest / highest acceptable hymn number. The SDA hymnal tops out near 700;
/// 999 is a generous ceiling that still rejects years and large counts.
const HYMN_NUMBER_MIN: i32 = 1;
const HYMN_NUMBER_MAX: i32 = 999;

/// Max words captured for a title candidate.
const TITLE_MAX_WORDS: usize = 6;

/// Minimum character length of a final title candidate.
const TITLE_MIN_CHARS: usize = 4;

/// Sentence-ending punctuation that bounds a captured title window.
const TITLE_STOP_PUNCT: &[char] = &['.', '!', '?', ';'];

/// Snippet cap (chars), char-boundary-safe — keeps logs/UI bounded.
const SNIPPET_MAX_CHARS: usize = 80;

/// How long a pending-hymn hold remains valid (user-directed: 20 seconds).
/// After this TTL, a bare number fragment will NOT complete the reference.
pub const PENDING_HYMN_TTL: Duration = Duration::from_secs(20);

/// State held between fragments when a hymn word was spotted but no number followed.
#[derive(Debug)]
struct PendingHymn {
    /// When the pending state was armed.
    armed_at: Instant,
    /// Snippet of the arming fragment for logging/UI.
    snippet: String,
}

pub struct SongSpotter {
    /// A hymn word was seen in a previous fragment but no number followed.
    /// Cleared on: completion, TTL expiry, or a subsequent fragment with
    /// substantial non-number content (see module-level disarm docs).
    pending: Option<PendingHymn>,
}

impl SongSpotter {
    #[must_use]
    pub fn new() -> Self {
        SongSpotter { pending: None }
    }

    /// Spot hymn-number and cued-title references in one fragment.
    ///
    /// Number references are unambiguous and take priority: if any
    /// `HymnNumber` is produced, title candidates from the same fragment are
    /// suppressed (a mixed utterance like "our opening hymn is 86" would
    /// otherwise yield a junk title "is 86").
    pub fn spot(&mut self, text: &str) -> Vec<SongQuery> {
        self.spot_at(text, Instant::now())
    }

    /// Clock-injectable variant used by tests to avoid `thread::sleep`.
    /// `now` represents the current time at which this fragment arrived.
    pub fn spot_at(&mut self, text: &str, now: Instant) -> Vec<SongQuery> {
        // Expire stale pending state before anything else.
        if let Some(ref p) = self.pending {
            if now.duration_since(p.armed_at) >= PENDING_HYMN_TTL {
                self.pending = None;
            }
        }

        // Check whether this fragment contains a hymn word (including licensed him/hem).
        let hymn_positions = find_all_hymn_positions(text);
        let has_hymn_word = !hymn_positions.is_empty();

        if has_hymn_word {
            // Normal same-fragment path: look for a number after each hymn word.
            let numbers = spot_hymn_numbers_with_positions(text, &hymn_positions);
            if !numbers.is_empty() {
                // A number was found → clear any pending state (this fragment resolved itself).
                self.pending = None;
                let titles = spot_titles(text);
                if !titles.is_empty() && numbers.is_empty() {
                    return dedup_preserving_order(titles);
                }
                return dedup_preserving_order(numbers);
            }
            // Hymn word found but no number: arm (or re-arm) pending hold.
            self.pending = Some(PendingHymn {
                armed_at: now,
                snippet: snippet_window(text),
            });
            // Fall through to try titles (singing cues can appear in the same fragment).
            return dedup_preserving_order(spot_titles(text));
        }

        // No hymn word in this fragment. If we have a pending hold, try first
        // to complete it as a number, then (on failure) as a title candidate.
        if let Some(ref pending) = self.pending {
            let pending_snippet = pending.snippet.clone();

            if let Some(number) = try_complete_pending_number(text) {
                // Number wins — emit and disarm (one shot).
                self.pending = None;
                return vec![SongQuery::HymnNumber {
                    number,
                    snippet: pending_snippet,
                }];
            }

            // Not a clean number. Attempt the fragment as a title candidate:
            // the armed pending hold acts as the cue license (same resolver
            // bands as the singing-cue path). Disarm either way — one shot.
            self.pending = None;
            if let Some(title) = try_pending_title(text) {
                return vec![SongQuery::Title(TitleCandidate {
                    text: title,
                    cued: true,
                    snippet: pending_snippet,
                })];
            }
        }

        // Neither hymn word nor pending completion — try titles only.
        dedup_preserving_order(spot_titles(text))
    }
}

impl Default for SongSpotter {
    fn default() -> Self {
        Self::new()
    }
}

/// Drop exact-duplicate queries, keeping first-seen order. Overlapping cue
/// phrases that are substrings of one another (e.g. "we stand and sing" and
/// "stand and sing") would otherwise emit the same title twice for one
/// utterance. Lists are tiny (a handful per fragment), so a linear scan is
/// cheaper than deriving `Hash`/`Ord` on [`SongQuery`].
fn dedup_preserving_order(queries: Vec<SongQuery>) -> Vec<SongQuery> {
    let mut out: Vec<SongQuery> = Vec::with_capacity(queries.len());
    for q in queries {
        if !out.contains(&q) {
            out.push(q);
        }
    }
    out
}

/// All (`byte_offset_after_hymn_word`) positions where a hymn word was found,
/// including cue-licensed "him"/"hem" occurrences (Fix 2).
///
/// Returns a list of `(after_pos, snippet_of_full_text)` so the caller can
/// iterate and try a number at each position.
fn find_all_hymn_positions(text: &str) -> Vec<usize> {
    let mut positions: Vec<usize> = Vec::new();

    // Standard hymn words ("hymn", "hymnal").
    for hymn_word in HYMN_WORDS {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], hymn_word) {
            let pos = from + rel;
            let after = pos + hymn_word.len();
            positions.push(after);
            from = after;
        }
    }

    // Cue-licensed "him"/"hem" (Fix 2): only count when a cue verb appears
    // within HIM_HEM_CUE_WINDOW tokens before the "him"/"hem" token.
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

    // Cue-licensed "human" (Fix 5): same cue-verb rule as "him"/"hem" — NOT
    // the stricter to-prefix rule used for "pm". Only the singular "human" is
    // recognized; "humans" (plural) never appears in worship cue patterns.
    {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], "human") {
            let pos = from + rel;
            let after = pos + "human".len();
            // Exclude "humans": the character immediately after "human" must
            // not be 's' (case-insensitive).  `after` is an ASCII offset so
            // the byte slice is safe.
            let next_char = text[after..].chars().next();
            let is_plural = next_char.is_some_and(|c| c == 's' || c == 'S');
            if !is_plural && him_hem_is_licensed(text, pos) {
                positions.push(after);
            }
            from = after;
        }
    }

    // Cue-licensed "pm" (Fix 3): stricter than him/hem — cue-verb rule AND
    // the token immediately before "pm" must be "to".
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

/// True when "him"/"hem" at byte `pos` in `text` is licensed by a cue verb
/// within [`HIM_HEM_CUE_WINDOW`] tokens before it.
///
/// Algorithm: split the text before `pos` into whitespace tokens (lowercase),
/// take the last `HIM_HEM_CUE_WINDOW` tokens, check if any is in
/// [`HIM_HEM_CUE_VERBS`].
fn him_hem_is_licensed(text: &str, pos: usize) -> bool {
    // `pos` is an ASCII-anchored byte offset → valid char boundary.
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

/// True when "pm" at byte `pos` in `text` qualifies as a hymn-word homophone
/// (Fix 3 — stricter than him/hem).
///
/// Two conditions must BOTH hold:
/// 1. A cue verb appears within [`HIM_HEM_CUE_WINDOW`] tokens before "pm"
///    (same rule as "him"/"hem").
/// 2. The token immediately before "pm" is "to" — "open to pm 43" passes;
///    "doors open at 3 pm" fails because "3" precedes "pm", not "to".
fn pm_is_licensed(text: &str, pos: usize) -> bool {
    // `pos` is an ASCII-anchored byte offset → valid char boundary.
    let before = &text[..pos];
    let tokens_before: Vec<&str> = before.split_whitespace().collect();

    // Condition 2 (cheaper): the token immediately before "pm" must be "to".
    let last_token = tokens_before
        .last()
        .map(|t| t.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase());
    if last_token.as_deref() != Some("to") {
        return false;
    }

    // Condition 1: a cue verb within the window.
    let window_start = tokens_before.len().saturating_sub(HIM_HEM_CUE_WINDOW);
    tokens_before[window_start..]
        .iter()
        .any(|t| {
            let lower = t.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_ascii_lowercase();
            HIM_HEM_CUE_VERBS.contains(&lower.as_str())
        })
}

/// Locate hymn words and, for each, attempt a cleanly-terminated number.
/// Uses the pre-computed position list to avoid re-scanning.
fn spot_hymn_numbers_with_positions(text: &str, positions: &[usize]) -> Vec<SongQuery> {
    let mut out = Vec::new();
    for &after in positions {
        // `after` is always a valid char boundary (ASCII-match offset).
        if let Some(number) = hymn_number_after(&text[after..]) {
            out.push(SongQuery::HymnNumber {
                number,
                snippet: snippet_window(text),
            });
        }
    }
    out
}

/// Try to complete a pending hymn hold from a fragment that should be
/// *essentially just a number*: optional leading fillers, then a single
/// spoken/digit number in 1..=999, with clean-run and unit-noun guards.
///
/// Returns the number when the fragment passes all guards, `None` otherwise.
/// On `None` the caller **disarms** the pending state (substantial content).
fn try_complete_pending_number(text: &str) -> Option<i32> {
    // Reuse the same logic as hymn_number_after — just apply it to the whole fragment.
    hymn_number_after(text)
}

/// Attempt the arriving fragment as a title candidate when a pending-hymn hold
/// failed number-completion. The hold acts as the cue license.
///
/// Hygiene (in order):
/// 1. Collect words, stopping at sentence punctuation.
/// 2. Strip leading [`PENDING_TITLE_LEADING_FILLERS`] (discourse starters like
///    "all", "let", "us", "then").
/// 3. Cap at [`PENDING_TITLE_MAX_WORDS`] words (8) — longer fragments are
///    conversation.
/// 4. No-digits rule: a fragment containing any digit, or consisting entirely
///    of spoken-number words, is not a title (the number path owns that space).
/// 5. Minimum [`TITLE_MIN_CHARS`] characters.
///
/// **Note:** Trailing-stopword stripping is intentionally skipped here. The
/// singing-cue path needs it because the congregation sometimes appends filler
/// after the title ("let's sing Amazing Grace together"), but a pending-hold
/// completion is an independent utterance where trailing words are part of the
/// title (corpus evidence: SDA #3 "God Himself Is With Us" — "with" and "us"
/// are real title words, not filler).
///
/// Returns the joined title text on success, `None` otherwise.
fn try_pending_title(text: &str) -> Option<String> {
    // Step 1 — collect original-casing words, stopping at sentence punctuation.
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

    // Step 2 — strip leading filler words.
    while let Some(first) = words.first() {
        if PENDING_TITLE_LEADING_FILLERS.contains(&first.to_ascii_lowercase().as_str()) {
            words.remove(0);
        } else {
            break;
        }
    }

    // Step 3 — cap: too many words → conversation, not a title.
    if words.len() > PENDING_TITLE_MAX_WORDS {
        return None;
    }

    if words.is_empty() {
        return None;
    }

    // Step 4 — no-digits rule.
    if title_is_numeric(&words) {
        return None;
    }

    // Step 5 — minimum length gate.
    let joined = words.join(" ");
    if joined.chars().count() < TITLE_MIN_CHARS {
        return None;
    }

    Some(joined)
}

/// Given the text AFTER a hymn word (or the entire fragment for pending
/// completion), skip up to two filler words then consume a number, returning
/// it ONLY when in range AND the consumption run ends cleanly (no trailing
/// number / number-word — which would mean a colloquial pair like "hymn two
/// fifty").
fn hymn_number_after(after_hymn: &str) -> Option<i32> {
    let tokens = tokenize(after_hymn);

    // Skip up to NUMBER_FILLER_SKIP_MAX leading filler words.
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
    // Clean-termination gate: a digit or recognized number-word at `next_idx`
    // means the run is colloquial/compound and we did not capture all of it
    // ("hymn two fifty" → consumed 2, "fifty" remains). Drop entirely.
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

/// True when the token at `idx` would extend a number we just consumed — a
/// digit token or a word `parse_spoken_number` recognizes.
fn run_continues(tokens: &[Token], idx: usize) -> bool {
    match tokens.get(idx) {
        Some(Token::Number(_)) => true,
        Some(Token::Word(w)) => parse_spoken_number(w).is_some(),
        _ => false,
    }
}

/// For each singing cue found, capture the bounded title window after it and,
/// after trimming filler/stopwords, emit a candidate when it survives the
/// precision gates.
fn spot_titles(text: &str) -> Vec<SongQuery> {
    let mut out = Vec::new();
    for cue in SINGING_CUE_PHRASES {
        let mut from = 0;
        while let Some(rel) = find_ascii_ci_word(&text[from..], cue) {
            let pos = from + rel;
            let after = pos + cue.len();
            // `after` is an ASCII-match offset → valid char boundary.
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

/// Capture up to [`TITLE_MAX_WORDS`] verbatim (original-casing) words after a
/// cue, stopping at the first word that ends with sentence punctuation, then
/// trim leading filler / trailing stopwords. Returns the joined title when it
/// passes the precision gates, else `None`.
fn title_after_cue(after_cue: &str) -> Option<String> {
    // Capture the window: whitespace-split, stop at the first word ENDING with
    // stop punctuation (include it with the punctuation trimmed), cap at 6.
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

    // Strip leading filler ("...hymn is Amazing Grace" → "Amazing Grace").
    while let Some(first) = words.first() {
        if TITLE_LEADING_FILLER.contains(&first.to_ascii_lowercase().as_str()) {
            words.remove(0);
        } else {
            break;
        }
    }
    // Strip trailing stopwords ("Blessed Assurance together" → "Blessed Assurance").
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
    // Reject candidates that are nothing but numbers — a number after a cue is
    // the number path's job, and a spoken-number-only title ("let's sing one
    // two three") is junk. Any digit token, or all-words-are-spoken-numbers.
    if title_is_numeric(&words) {
        return None;
    }

    let text = words.join(" ");
    if text.chars().count() < TITLE_MIN_CHARS {
        return None;
    }
    Some(text)
}

/// True when a captured title window contains a digit OR consists solely of
/// spoken-number words — either way it is not a real title.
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

/// A short, char-boundary-safe window of the original fragment for logging/UI.
/// Local helper (the stt.rs `truncate_safe` precedent lives in another crate).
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

    /// Convenience: spot a single fragment with a fresh spotter.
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
        // "our opening hymn" is a cue AND "hymn ... 86" is a number — emit only
        // the number, never a junk "is 86" title.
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
        // "hymn two fifty" — consume 2, see "fifty" → dirty → emit nothing.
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
        // Long clause after a cue captures at most six words (no stop punct, no
        // trailing stopword in the first six here).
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
        // The title window is all "é…" (one long "word"); not numeric, ≥4 chars.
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
        // The second hymn word "hymnal" is recognized too. ("to" is not in the
        // deliberately-minimal filler set, so the number follows directly or
        // via "number"/"no"/"is" — here, directly.)
        let out = spot("from the hymnal 415");
        assert_eq!(out.len(), 1);
        assert!(matches!(out[0], SongQuery::HymnNumber { number: 415, .. }));
    }

    // ── Fix 1: Cross-fragment hold ────────────────────────────────────────────

    #[test]
    fn pending_hold_completes_on_next_fragment() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        // Fragment 0: hymn word, no number → arms pending.
        let f0 = s.spot_at("please open to hymn", t0);
        assert_eq!(f0, vec![], "no number yet");
        assert!(s.pending.is_some(), "pending should be armed");
        // Fragment 1: bare number → completes.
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
        // Arm the hold.
        s.spot_at("please open to hymn", t0);
        assert!(s.pending.is_some());
        // Fragment arrives after the TTL has expired.
        let expired = t0 + PENDING_HYMN_TTL + Duration::from_secs(1);
        let result = s.spot_at("43", expired);
        assert_eq!(result, vec![], "TTL expired — no hymn number emitted");
        assert!(s.pending.is_none());
    }

    #[test]
    fn pending_hold_within_ttl_fires() {
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("please open to hymn", t0);
        // 19 seconds later — still within the 20s TTL.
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
        // "43 people came forward" — pending was armed, but unit noun → disarm, no emit.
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
        // "open the door" then "43" — no hymn word, no pending, no completion.
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open the door", t0);
        assert!(s.pending.is_none(), "no hymn word — pending must NOT arm");
        let result = s.spot_at("43", t0 + Duration::from_secs(1));
        assert_eq!(result, vec![], "no pending hold — bare number is ignored");
    }

    #[test]
    fn pending_hold_rearmed_on_new_hymn_word() {
        // Fragment 0: "open to hymn" → arms. Fragment 1: "hymn of praise" (new
        // hymn word, still no number) → re-arms with new timestamp.
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        s.spot_at("open to hymn", t0);
        // Second hymn word one second later — re-arms.
        s.spot_at("what a beautiful hymn", t0 + Duration::from_secs(1));
        assert!(s.pending.is_some());
        // Number arrives 2s after the re-arm (still within TTL).
        let result = s.spot_at("86", t0 + Duration::from_secs(2));
        assert_eq!(
            result[0],
            SongQuery::HymnNumber {
                number: 86,
                snippet: "what a beautiful hymn".to_string(),
            }
        );
    }

    // ── Fix 2: Cue-licensed him/hem ───────────────────────────────────────────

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
        // "let us sing him 40" — "sing" is 1 token before "him" ✓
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
        // "I said to him 50 times" — no cue verb AND unit noun "times".
        let out = spot("I said to him 50 times");
        assert_eq!(out, vec![], "unlicensed him + unit noun must produce nothing");
    }

    #[test]
    fn unlicensed_him_with_number_rejected() {
        // "I gave it to him 20 dollars" — no cue verb in window.
        let out = spot("I gave it to him 20 dollars");
        assert_eq!(out, vec![]);
    }

    #[test]
    fn him_without_cue_verb_in_window_rejected() {
        // "she walked up to him" then "40" — "walked" is not a cue verb.
        let mut s = SongSpotter::new();
        let t0 = Instant::now();
        // Fragment 0: "she walked up to him" — unlicensed "him", no pending armed.
        let f0 = s.spot_at("she walked up to him", t0);
        assert_eq!(f0, vec![]);
        assert!(s.pending.is_none(), "unlicensed him must not arm pending");
        // Fragment 1: "40" — no pending → nothing.
        let f1 = s.spot_at("40", t0 + Duration::from_secs(1));
        assert_eq!(f1, vec![]);
    }

    #[test]
    fn sing_to_him_a_new_song_no_number() {
        // "sing to him a new song" — "sing" licenses "him" but no number follows.
        // Arms pending, then there is no number → eventually nothing fires.
        let out = spot("sing to him a new song");
        // No number → nothing emitted on this fragment; pending is armed but
        // that's state we don't surface in this single-fragment test.
        assert_eq!(out, vec![]);
    }

    #[test]
    fn cue_licensed_him_then_pending_number() {
        // "open to him" (cross-fragment): arms pending. Then "51" completes it.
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
