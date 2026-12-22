use std::collections::HashSet;
use std::time::Instant;

use serde::Serialize;

use crate::direct::parser::number_prefix;

/// Reading mode pauses after this many milliseconds without a verse match.
/// The verses stay loaded so it can pick up again.
const READING_MODE_TIMEOUT_MS: u128 = 180_000;

/// Share of a verse's words the transcript must contain to count as a match.
const MIN_WORD_OVERLAP: f64 = 0.40;

#[derive(Debug, Clone)]
struct LoadedVerse {
    verse_number: i32,
    text: String,
    /// Lowercase words, computed once at load.
    words: HashSet<String>,
    word_count: usize,
}

/// Emitted when reading mode moves to a new verse.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReadingAdvance {
    /// The translation the verse text is in: the one its chapter was loaded
    /// in, which may differ from the translation picked since.
    pub translation_id: i64,
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
    pub verse_text: String,
    pub reference: String,
    pub confidence: f64,
}

/// Asks the caller to switch chapters. The caller loads the new chapter from
/// the database and calls [`ReadingMode::start`].
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChapterChange {
    pub book_number: i32,
    pub book_name: String,
    pub new_chapter: i32,
    /// Verse to start at, such as 5 for "chapter 3 verse 5". `None` means
    /// the first verse the chapter has.
    pub start_verse: Option<i32>,
}

/// How to read a bare number, based on what was said before it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum BareNumberContext {
    /// A bare number is a verse in the current chapter.
    None,
    /// Someone said "Genesis chapter", so the next bare number is a chapter.
    ExpectingChapter,
    /// We just moved to a chapter, so the next bare number is a verse in it.
    ExpectingVerse,
}

/// Tracks the current reading position and matches transcripts against
/// expected verse text to auto-advance through a passage.
///
/// Direct detection starts it when it catches a verse reference. It loads
/// the chapter's verses, and on each transcript compares word overlap with
/// the current and next verses to tell when the reader has moved on.
pub struct ReadingMode {
    active: bool,
    /// The translation the loaded verses are in.
    translation_id: i64,
    book_number: i32,
    book_name: String,
    chapter: i32,
    /// Index into `verses` of the verse being read.
    current_index: usize,
    /// Every verse in the chapter.
    verses: Vec<LoadedVerse>,
    last_match_time: Instant,
    /// Transcript text since the last advance, so a verse can match across
    /// several fragments.
    accumulated_text: String,
    bare_number_context: BareNumberContext,
    /// The speaker went to a chapter that couldn't be opened, so verse numbers
    /// and "next" don't mean the loaded chapter. Reading its words finds the place again.
    lost: bool,
}

impl ReadingMode {
    /// Creates an inactive instance.
    pub fn new() -> Self {
        Self {
            active: false,
            translation_id: 0,
            book_number: 0,
            book_name: String::new(),
            chapter: 0,
            current_index: 0,
            verses: Vec::new(),
            last_match_time: Instant::now(),
            accumulated_text: String::new(),
            bare_number_context: BareNumberContext::None,
            lost: false,
        }
    }

    /// Activates reading mode at `start_verse`.
    ///
    /// `verses` holds `(verse_number, verse_text)` pairs for the whole
    /// chapter, in `translation_id`. Verses without words are dropped. Returns
    /// `false`, with the cursor where it was, when that leaves no `start_verse`.
    #[must_use = "a refused start leaves the old chapter loaded"]
    pub fn start(
        &mut self,
        translation_id: i64,
        book_number: i32,
        book_name: &str,
        chapter: i32,
        start_verse: i32,
        verses: Vec<(i32, String)>,
    ) -> bool {
        // Keep the whole chapter so "verse N" can also go backward.
        let loaded: Vec<LoadedVerse> = verses
            .into_iter()
            .filter(|(_, text)| !text.trim().is_empty())
            .map(|(v, text)| {
                let words = text_to_word_set(&text);
                let word_count = words.len();
                LoadedVerse {
                    verse_number: v,
                    text,
                    words,
                    word_count,
                }
            })
            .collect();

        let Some(start_index) = loaded.iter().position(|v| v.verse_number == start_verse) else {
            log::warn!("[READING] {book_name} {chapter}:{start_verse} isn't in this translation");
            self.lost |= (book_number, chapter) != (self.book_number, self.chapter);
            self.bare_number_context = BareNumberContext::None;
            self.accumulated_text.clear();
            return false;
        };

        log::info!(
            "[READING] Started: {book_name} {chapter}:{start_verse} ({} verses loaded)",
            loaded.len()
        );

        self.active = true;
        self.translation_id = translation_id;
        self.book_number = book_number;
        self.book_name = book_name.to_string();
        self.chapter = chapter;
        self.current_index = start_index;
        self.verses = loaded;
        self.last_match_time = Instant::now();
        self.accumulated_text.clear();
        self.lost = false;
        true
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    /// True after the speaker went to a chapter that couldn't be opened.
    pub fn is_lost(&self) -> bool {
        self.lost
    }

    /// True while verses are loaded, including when paused.
    pub fn has_verses(&self) -> bool {
        !self.verses.is_empty()
    }

    /// Resumes at the current verse after a pause.
    pub fn resume(&mut self) {
        if !self.verses.is_empty() {
            self.active = true;
            self.last_match_time = Instant::now();
            let verse = self.verses.get(self.current_index).map_or(0, |v| v.verse_number);
            log::info!("[READING] Resumed at: {} {}:{verse}", self.book_name, self.chapter);
        }
    }

    pub fn current_book(&self) -> i32 {
        self.book_number
    }

    pub fn current_chapter(&self) -> i32 {
        self.chapter
    }

    pub fn current_book_name(&self) -> &str {
        &self.book_name
    }

    /// The current verse, or `None` while inactive.
    pub fn current_verse(&self) -> Option<i32> {
        if self.active {
            self.verses.get(self.current_index).map(|v| v.verse_number)
        } else {
            None
        }
    }

    /// Makes the next bare number count as a chapter. Call this when a
    /// "book chapter" phrase arrives without a number.
    pub fn set_expecting_chapter(&mut self) {
        self.bare_number_context = BareNumberContext::ExpectingChapter;
        log::info!("[READING] Context set to ExpectingChapter");
    }

    /// Turns reading mode off and drops the loaded verses. Called when the
    /// user switches the toggle off.
    pub fn deactivate(&mut self) {
        if self.active || !self.verses.is_empty() {
            log::info!("[READING] Deactivated (verses cleared)");
        }
        self.active = false;
        self.verses.clear();
        self.accumulated_text.clear();
    }

    /// Looks for a chapter command such as "chapter N", "next chapter", or
    /// "previous chapter". Returns a [`ChapterChange`] when the text asks for
    /// a different chapter.
    ///
    /// Text ending in "chapter" with no number makes the next bare number
    /// count as a chapter.
    pub fn check_chapter_command(&mut self, text: &str) -> Option<ChapterChange> {
        if self.verses.is_empty() {
            return None;
        }

        let lower = text.to_lowercase();
        let trimmed = lower.trim();

        // "next chapter" and "previous chapter" are handled further down.
        if !trimmed.contains("next") && !trimmed.contains("previous") {
            if (trimmed.contains("chapter") && trimmed.ends_with("chapter")) || trimmed.ends_with("chapter?") || trimmed.ends_with("chapter.") {
                log::info!("[READING] Detected 'chapter' keyword without number - expecting chapter number next");
                self.bare_number_context = BareNumberContext::ExpectingChapter;
                return None; // No navigation yet, just set context
            }
        }

        if self.bare_number_context != BareNumberContext::None {
            if let Some((first_num, rest)) = parse_number_and_rest(trimmed) {
                let rest_trimmed = rest.trim();

                match self.bare_number_context {
                    BareNumberContext::ExpectingChapter => {
                        // Two numbers, like "5 2", mean chapter 5 verse 2.
                        if let Some((second_num, rest_after_second)) = parse_number_and_rest(rest_trimmed) {
                            if rest_after_second.trim().is_empty() {
                                log::info!("[READING] Two numbers '{first_num} {second_num}' interpreted as chapter:verse (context: ExpectingChapter)");
                                self.bare_number_context = BareNumberContext::None;
                                return Some(ChapterChange {
                                    book_number: self.book_number,
                                    book_name: self.book_name.clone(),
                                    new_chapter: first_num,
                                    start_verse: Some(second_num),
                                });
                            }
                        }
                        else if rest_trimmed.is_empty() {
                            log::info!("[READING] Bare number {first_num} interpreted as chapter (context: ExpectingChapter)");
                            self.bare_number_context = BareNumberContext::ExpectingVerse;
                            return Some(ChapterChange {
                                book_number: self.book_number,
                                book_name: self.book_name.clone(),
                                new_chapter: first_num,
                                start_verse: None,
                            });
                        }
                    }
                    BareNumberContext::ExpectingVerse => {
                        if rest_trimmed.is_empty() {
                            log::info!("[READING] Bare number {first_num} interpreted as verse (context: ExpectingVerse)");
                            self.bare_number_context = BareNumberContext::None;
                            // check_verse_number_reference moves to the verse.
                            return None;
                        }
                    }
                    BareNumberContext::None => {}
                }
            }
        }

        let relative = ["next chapter", "previous chapter"].contains(&trimmed.trim_end_matches('.'));
        if self.lost && relative {
            return None;
        }

        if trimmed == "next chapter" || trimmed == "next chapter." {
            let new_chapter = self.chapter + 1;
            log::info!("[READING] 'Next chapter' command detected → chapter {new_chapter}");
            return Some(ChapterChange {
                book_number: self.book_number,
                book_name: self.book_name.clone(),
                new_chapter,
                start_verse: None,
            });
        }

        if trimmed == "previous chapter" || trimmed == "previous chapter." {
            if self.chapter > 1 {
                let new_chapter = self.chapter - 1;
                log::info!("[READING] 'Previous chapter' command detected → chapter {new_chapter}");
                return Some(ChapterChange {
                    book_number: self.book_number,
                    book_name: self.book_name.clone(),
                    new_chapter,
                    start_verse: None,
                });
            }
            return None;
        }

        // "chapter N", "chapter N verse M", or "N verse M" anywhere in the text.
        log::debug!("[READING] Attempting to extract chapter and verse from: {:?}", trimmed);
        let (chapter_num, verse_num) = extract_chapter_and_verse(trimmed)?;
        log::debug!("[READING] Extracted: chapter={}, verse={:?}", chapter_num, verse_num);

        if chapter_num == self.chapter && verse_num.is_none() {
            log::debug!("[READING] Ignoring same chapter {} without specific verse", chapter_num);
            self.lost = false;
            return None;
        }

        if let Some(verse) = verse_num {
            log::info!("[READING] Chapter change command detected: chapter {chapter_num} verse {verse}");
            self.bare_number_context = BareNumberContext::None;
        } else {
            log::info!("[READING] Chapter change command detected: chapter {chapter_num}");
            self.bare_number_context = BareNumberContext::ExpectingVerse;
        }

        Some(ChapterChange {
            book_number: self.book_number,
            book_name: self.book_name.clone(),
            new_chapter: chapter_num,
            start_verse: verse_num,
        })
    }

    /// Checks a transcript fragment and returns a [`ReadingAdvance`] if the
    /// reader has moved to a new verse.
    ///
    /// Pauses after three minutes without a match. A "verse N" command still
    /// works while paused and turns reading mode back on.
    pub fn check_transcript(&mut self, text: &str) -> Option<ReadingAdvance> {
        if !self.active || self.verses.is_empty() {
            return None;
        }

        // Pause but keep the verses, so "verse N" can turn it back on.
        if self.last_match_time.elapsed().as_millis() > READING_MODE_TIMEOUT_MS
            && self.active
        {
            log::info!("[READING] Timeout, pausing (toggle still on, verses retained)");
            self.active = false;
        }

        // Commands like "verse three" work even while paused.
        if !self.verses.is_empty() {
            if let Some(advance) = self.check_verse_number_reference(text) {
                self.active = true; // resume if paused
                return Some(advance);
            }
        }

        if !self.active {
            return None;
        }

        if !self.accumulated_text.is_empty() {
            self.accumulated_text.push(' ');
        }
        self.accumulated_text.push_str(text);

        // Only advance_to clears this, so it keeps growing until a match or
        // the timeout. Log when it gets big.
        if self.accumulated_text.len() > 4096 {
            log::warn!(
                "[READING] accumulated_text large: {} bytes (no advance since last clear)",
                self.accumulated_text.len(),
            );
        }

        let transcript_words = text_to_word_set(&self.accumulated_text);

        if let Some(current) = self.verses.get(self.current_index) {
            let overlap = word_overlap(&transcript_words, &current.words, current.word_count);
            if overlap >= MIN_WORD_OVERLAP {
                // Matching the current verse alone isn't enough to advance.
                // Move on only if the text also matches the next verse.
                let next_idx = self.current_index + 1;
                if next_idx < self.verses.len() {
                    let next = &self.verses[next_idx];
                    let next_overlap = word_overlap(&transcript_words, &next.words, next.word_count);

                    if next_overlap >= MIN_WORD_OVERLAP {
                        return self.advance_to(next_idx);
                    }
                }

                self.last_match_time = Instant::now();
                self.lost = false;
                return None;
            }
        }

        // The reader may have moved on before we matched the current verse.
        let next_idx = self.current_index + 1;
        if next_idx < self.verses.len() {
            let next = &self.verses[next_idx];
            let overlap = word_overlap(&transcript_words, &next.words, next.word_count);
            if overlap >= MIN_WORD_OVERLAP {
                return self.advance_to(next_idx);
            }
        }

        // Or skipped a verse.
        let skip_idx = self.current_index + 2;
        if skip_idx < self.verses.len() {
            let skip = &self.verses[skip_idx];
            let overlap = word_overlap(&transcript_words, &skip.words, skip.word_count);
            if overlap >= MIN_WORD_OVERLAP {
                return self.advance_to(skip_idx);
            }
        }

        None
    }

    /// Handles verse navigation commands:
    /// - "verse three" or "verse 4" jumps to that verse.
    /// - "next" or "next verse" moves forward one.
    /// - "previous verse" or "go back" moves back one.
    /// - A bare number after a chapter change jumps to that verse.
    fn check_verse_number_reference(&mut self, text: &str) -> Option<ReadingAdvance> {
        if self.lost {
            return None;
        }

        let lower = text.to_lowercase();
        let trimmed = lower.trim();

        if self.bare_number_context == BareNumberContext::ExpectingVerse {
            if let Some((num, rest)) = parse_number_and_rest(trimmed) {
                if rest.trim().is_empty() {
                    log::info!("[READING] Bare number {num} interpreted as verse (context: ExpectingVerse)");
                    self.bare_number_context = BareNumberContext::None;
                    for (idx, v) in self.verses.iter().enumerate() {
                        if v.verse_number == num {
                            return self.advance_to(idx);
                        }
                    }
                    log::warn!("[READING] Verse {} not found in loaded verses", num);
                    return None;
                }
            }
        }

        if trimmed == "next" || trimmed == "next." || trimmed == "next verse"
            || trimmed == "next verse." {
            let next_idx = self.current_index + 1;
            if next_idx < self.verses.len() {
                log::info!("[READING] 'Next' command detected");
                return self.advance_to(next_idx);
            }
            return None;
        }

        if trimmed == "previous verse" || trimmed == "previous verse."
            || trimmed == "go back" || trimmed == "go back." {
            if self.current_index > 0 {
                let prev_idx = self.current_index - 1;
                log::info!("[READING] 'Previous' command detected");
                return self.advance_to(prev_idx);
            }
            return None;
        }

        // Deepgram sometimes stutters, as in "verse verse four".
        let cleaned = trimmed
            .replace("verse verse ", "verse ")
            .replace("verses verses ", "verses ");

        let verse_num = extract_verse_number(&cleaned)?;

        for (idx, v) in self.verses.iter().enumerate() {
            if v.verse_number == verse_num {
                log::info!("[READING] Verse number reference detected: verse {verse_num}");
                return self.advance_to(idx);
            }
        }

        None
    }

    /// Moves to the verse at `index` and returns the advance event.
    fn advance_to(&mut self, index: usize) -> Option<ReadingAdvance> {
        self.verses.get(index)?;
        self.current_index = index;
        self.last_match_time = Instant::now();
        self.accumulated_text.clear();
        self.lost = false;

        let advance = self.current()?;
        log::info!("[READING] Advanced to: {}", advance.reference);
        Some(advance)
    }

    /// The verse at the cursor, as the event that shows it.
    pub fn current(&self) -> Option<ReadingAdvance> {
        let verse = self.verses.get(self.current_index)?;
        Some(ReadingAdvance {
            translation_id: self.translation_id,
            book_number: self.book_number,
            book_name: self.book_name.clone(),
            chapter: self.chapter,
            verse: verse.verse_number,
            verse_text: verse.text.clone(),
            reference: format!("{} {}:{}", self.book_name, self.chapter, verse.verse_number),
            confidence: 1.0,
        })
    }
}

impl Default for ReadingMode {
    fn default() -> Self {
        Self::new()
    }
}

/// Finds a verse number in phrases like "let's go to verse five", "give me
/// verse 4", or a single bare number like "3." or "five".
///
/// Returns `None` for two numbers like "5 2" or "five two".
/// `check_chapter_command` reads those as chapter 5 verse 2.
fn extract_verse_number(text: &str) -> Option<i32> {
    for keyword in &["verse ", "verses "] {
        if let Some(pos) = text.find(keyword) {
            let rest = &text[pos + keyword.len()..];
            return parse_number_token(rest);
        }
    }

    // "first N" only counts at the start.
    if let Some(rest) = text.strip_prefix("first ") {
        return parse_number_token(rest);
    }

    if let Some((first_num, rest_after_first)) = parse_number_and_rest(text) {
        let rest_trimmed = rest_after_first.trim_start();
        // A second number means chapter and verse.
        if let Some((_second_num, _)) = parse_number_and_rest(rest_trimmed) {
            log::debug!("[READING] Found two numbers '{} {}...' - deferring to chapter command handler",
                first_num, rest_trimmed.split_whitespace().next().unwrap_or(""));
            return None; // Let check_chapter_command handle it
        }
        return Some(first_num);
    }

    None
}

/// Parses a digit or spoken number at the start of `text`. Accepts 1 to 176,
/// the most verses in any chapter.
fn parse_number_token(text: &str) -> Option<i32> {
    number_prefix(text).map(|(number, _)| number).filter(|number| (1..=176).contains(number))
}

/// Reads a chapter and optional verse. "chapter 3" gives `(3, None)`.
/// "chapter 3 verse 5" and "3 verse 5" give `(3, Some(5))`.
fn extract_chapter_and_verse(text: &str) -> Option<(i32, Option<i32>)> {
    if let Some(pos) = text.find("chapter ") {
        let rest = &text[pos + "chapter ".len()..];
        log::debug!("[EXTRACT] Found 'chapter', rest: {:?}", rest);
        if let Some((chapter, rest_after_chapter)) = parse_number_and_rest(rest) {
            log::debug!("[EXTRACT] Parsed chapter={}, rest_after_chapter: {:?}", chapter, rest_after_chapter);
            if let Some(verse_pos) = rest_after_chapter.find("verse ") {
                let verse_rest = &rest_after_chapter[verse_pos + "verse ".len()..];
                log::debug!("[EXTRACT] Found 'verse' at pos {}, verse_rest: {:?}", verse_pos, verse_rest);
                if let Some((verse, _)) = parse_number_and_rest(verse_rest) {
                    log::debug!("[EXTRACT] Parsed verse={}", verse);
                    return Some((chapter, Some(verse)));
                } else {
                    log::debug!("[EXTRACT] Failed to parse verse number from: {:?}", verse_rest);
                }
            } else {
                log::debug!("[EXTRACT] No 'verse ' keyword found in: {:?}", rest_after_chapter);
            }
            return Some((chapter, None));
        }
    }

    // No "chapter" keyword, as in "3 verse 5".
    if let Some((chapter, rest_after_number)) = parse_number_and_rest(text) {
        log::debug!("[EXTRACT] Number-first pattern: chapter={}, rest: {:?}", chapter, rest_after_number);
        if let Some(verse_pos) = rest_after_number.find("verse ") {
            let verse_rest = &rest_after_number[verse_pos + "verse ".len()..];
            if let Some((verse, _)) = parse_number_and_rest(verse_rest) {
                return Some((chapter, Some(verse)));
            }
        }
    }

    None
}

/// Parses a number at the start of `text` and returns it with the rest of
/// the text.
fn parse_number_and_rest(text: &str) -> Option<(i32, &str)> {
    number_prefix(text)
}

/// Lowercase words of `text` with punctuation removed, except apostrophes.
fn text_to_word_set(text: &str) -> HashSet<String> {
    text.split_whitespace()
        .map(|w| {
            w.to_lowercase()
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '\'')
                .collect::<String>()
        })
        .filter(|w| w.len() >= 2) // Skip single-char words
        .collect()
}

/// Fraction of `verse_words` that appear in `transcript_words`.
fn word_overlap(
    transcript_words: &HashSet<String>,
    verse_words: &HashSet<String>,
    verse_word_count: usize,
) -> f64 {
    if verse_word_count == 0 {
        return 0.0;
    }
    let matches = verse_words.intersection(transcript_words).count();
    #[expect(clippy::cast_precision_loss, reason = "word counts are small enough for f64 precision")]
    { matches as f64 / verse_word_count as f64 }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_verses() -> Vec<(i32, String)> {
        vec![
            (28, "For it seemed good to the Holy Ghost, and to us, to lay upon you no greater burden than these necessary things;".to_string()),
            (29, "That ye abstain from meats offered to idols, and from blood, and from things strangled, and from fornication: from which if ye keep yourselves, ye shall do well. Fare ye well.".to_string()),
            (30, "So when they were dismissed, they came to Antioch: and when they had gathered the multitude together, they delivered the epistle:".to_string()),
            (31, "Which when they had read, they rejoiced for the consolation.".to_string()),
        ]
    }

    #[test]
    fn test_starts_inactive() {
        let rm = ReadingMode::new();
        assert!(!rm.is_active());
        assert!(rm.current_verse().is_none());
    }

    #[test]
    fn test_start_activates() {
        let mut rm = ReadingMode::new();

        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        assert!(rm.is_active());
        assert_eq!(rm.current_verse(), Some(28));
    }

    #[test]
    fn test_advance_on_next_verse_match() {
        let mut rm = ReadingMode::new();

        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));

        let r = rm.check_transcript("it seemed good to the Holy Ghost and to us to lay upon you no greater burden than these necessary things");
        assert!(r.is_none());

        let r = rm.check_transcript("that ye abstain from meats offered to idols and from blood and from things strangled and from fornication");
        assert!(r.is_some());
        let advance = r.unwrap();
        assert_eq!(advance.verse, 29);
        assert_eq!(advance.reference, "Acts 15:29");
    }

    #[test]
    fn an_advance_carries_the_translation_its_chapter_was_loaded_in() {
        let mut rm = ReadingMode::new();

        // Loaded in translation 3. A later switch elsewhere doesn't change these words.
        assert!(rm.start(3, 44, "Acts", 15, 28, sample_verses()));
        let advance = rm
            .check_transcript("that ye abstain from meats offered to idols and from blood and from things strangled and from fornication")
            .unwrap();
        assert_eq!(advance.translation_id, 3);
    }

    #[test]
    fn test_deactivate() {
        let mut rm = ReadingMode::new();

        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        assert!(rm.is_active());
        rm.deactivate();
        assert!(!rm.is_active());
    }

    #[test]
    fn test_no_match_returns_none() {
        let mut rm = ReadingMode::new();

        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));

        let r = rm.check_transcript("the weather is nice today and I like coffee");
        assert!(r.is_none());
    }

    #[test]
    fn test_word_overlap_function() {
        let transcript = text_to_word_set("for it seemed good to the holy ghost");
        let verse = text_to_word_set("For it seemed good to the Holy Ghost, and to us, to lay upon you no greater burden than these necessary things;");
        let count = verse.len();
        let overlap = word_overlap(&transcript, &verse, count);
        assert!(overlap > 0.3); // At least some overlap
    }

    #[test]
    fn test_extract_verse_number_with_prefix() {
        assert_eq!(extract_verse_number("let's go to verse five"), Some(5));
        assert_eq!(extract_verse_number("give me verse nine"), Some(9));
        assert_eq!(extract_verse_number("go to verse 4"), Some(4));
        assert_eq!(extract_verse_number("let's go to verse twenty"), Some(20));
    }

    #[test]
    fn spoken_verse_keeps_both_halves_of_a_compound() {
        assert_eq!(extract_verse_number("now verse thirty-three"), Some(33));
    }

    #[test]
    fn test_extract_verse_number_direct() {
        assert_eq!(extract_verse_number("verse eight"), Some(8));
        assert_eq!(extract_verse_number("verse eight,"), Some(8));
        assert_eq!(extract_verse_number("verse 3"), Some(3));
        assert_eq!(extract_verse_number("verse three."), Some(3));
    }

    #[test]
    fn test_extract_verse_number_bare() {
        assert_eq!(extract_verse_number("3."), Some(3));
        assert_eq!(extract_verse_number("12"), Some(12));
    }

    #[test]
    fn test_extract_verse_number_no_match() {
        assert_eq!(extract_verse_number("hello world"), None);
        assert_eq!(extract_verse_number("the weather is nice"), None);
    }

    #[test]
    fn test_backward_verse_navigation() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text content here.")))
            .collect();

        assert!(rm.start(1, 1, "Genesis", 5, 6, verses));
        assert_eq!(rm.current_verse(), Some(6));

        let r = rm.check_transcript("verse three");
        assert!(r.is_some());
        assert_eq!(r.unwrap().verse, 3);
    }

    #[test]
    fn test_start_positions_cursor_at_start_verse() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=31)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();

        assert!(rm.start(1, 44, "Acts", 15, 28, verses));
        assert_eq!(rm.current_verse(), Some(28));
    }

    #[test]
    fn a_missing_start_verse_leaves_the_cursor_alone() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 44, "Acts", 15, 29, sample_verses()));

        assert!(!rm.start(1, 40, "Matthew", 17, 21, vec![(20, "Faith.".into()), (22, "Galilee.".into())]));

        assert_eq!((rm.current_book(), rm.current_verse()), (44, Some(29)));
    }

    #[test]
    fn verse_numbers_wait_until_the_reader_is_found_again() {
        let verse_29 = "that ye abstain from meats offered to idols and from blood and from things strangled and from fornication";
        let lost = || {
            let mut rm = ReadingMode::new();
            assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
            assert_eq!(rm.check_chapter_command("chapter 40").map(|c| c.new_chapter), Some(40));
            assert!(!rm.start(1, 44, "Acts", 40, 1, vec![]));
            for text in ["30", "verse 30", "next verse", "go back"] {
                assert_eq!(rm.check_transcript(text), None, "{text}");
            }
            assert_eq!(rm.check_chapter_command("next chapter"), None);
            rm
        };

        let mut read_on = lost();
        assert_eq!(read_on.check_transcript(verse_29).map(|a| a.verse), Some(29));
        assert_eq!(read_on.check_transcript("verse 31").map(|a| a.verse), Some(31));

        let mut named = lost();
        assert_eq!(named.check_chapter_command("back in chapter 15"), None);
        assert_eq!(named.check_transcript("verse 31").map(|a| a.verse), Some(31));
    }

    #[test]
    fn a_missing_verse_in_the_open_chapter_keeps_verse_numbers_working() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 44, "Acts", 15, 28, sample_verses()));
        assert!(!rm.start(1, 44, "Acts", 15, 90, sample_verses()));
        assert_eq!(rm.check_transcript("verse 30").map(|a| a.verse), Some(30));
    }

    #[test]
    fn blank_verses_are_never_shown() {
        let mut rm = ReadingMode::new();
        let verses = vec![(1, "One.".into()), (2, " ".into()), (3, "Three.".into())];
        assert!(rm.start(1, 40, "Matthew", 17, 1, verses));

        assert_eq!(rm.check_transcript("verse 2"), None);
        assert_eq!(rm.current_verse(), Some(1));
        assert_eq!(rm.check_transcript("next verse").map(|a| a.reference), Some("Matthew 17:3".into()));
    }

    #[test]
    fn test_chapter_command_detected() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "In the beginning.".to_string())]));

        let result = rm.check_chapter_command("let's go to chapter seven");
        assert_eq!(
            result,
            Some(ChapterChange {
                book_number: 1,
                book_name: "Genesis".to_string(),
                new_chapter: 7,
                start_verse: None,
            })
        );
    }

    #[test]
    fn test_chapter_command_with_digit() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

        let result = rm.check_chapter_command("let's go to chapter 8");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 8);
    }

    #[test]
    fn test_chapter_command_same_chapter_ignored() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

        let result = rm.check_chapter_command("chapter five");
        assert_eq!(result, None);
    }

    #[test]
    fn test_chapter_command_no_verses_ignored() {
        let mut rm = ReadingMode::new();
        let result = rm.check_chapter_command("chapter seven");
        assert_eq!(result, None);
    }

    #[test]
    fn test_next_chapter_command() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

        let result = rm.check_chapter_command("next chapter");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 6);
    }

    #[test]
    fn test_previous_chapter_command() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]));

        let result = rm.check_chapter_command("previous chapter");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 4);
    }

    #[test]
    fn test_previous_chapter_at_chapter_1() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 1, 1, vec![(1, "Text.".to_string())]));

        let result = rm.check_chapter_command("previous chapter");
        assert_eq!(result, None);
    }

    #[test]
    fn test_chapter_verse_command() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]));

        let result = rm.check_chapter_command("chapter 3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }

    #[test]
    fn test_number_verse_command() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]));

        let result = rm.check_chapter_command("3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }

    #[test]
    fn test_spoken_chapter_verse_command() {
        let mut rm = ReadingMode::new();
        assert!(rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]));

        let result = rm.check_chapter_command("chapter three verse five");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }

    #[test]
    fn test_extract_chapter_and_verse() {
        assert_eq!(extract_chapter_and_verse("chapter 3"), Some((3, None)));
        assert_eq!(extract_chapter_and_verse("chapter 3 verse 5"), Some((3, Some(5))));
        assert_eq!(extract_chapter_and_verse("3 verse 5"), Some((3, Some(5))));
        assert_eq!(extract_chapter_and_verse("chapter three verse five"), Some((3, Some(5))));
        assert_eq!(extract_chapter_and_verse("chapter three verse five."), Some((3, Some(5))));
        assert_eq!(extract_chapter_and_verse("hello world"), None);
    }

    #[test]
    fn test_extract_verse_number_spoken() {
        assert_eq!(extract_verse_number("five"), Some(5));
        assert_eq!(extract_verse_number("three"), Some(3));
        assert_eq!(extract_verse_number("five?"), Some(5));
        assert_eq!(extract_verse_number("verse five"), Some(5));
        assert_eq!(extract_verse_number("5"), Some(5));

        // check_chapter_command handles two numbers.
        assert_eq!(extract_verse_number("five two"), None);
        assert_eq!(extract_verse_number("5 2"), None);
        assert_eq!(extract_verse_number("three five"), None);
        assert_eq!(extract_verse_number("3 5"), None);
    }

    #[test]
    fn test_bare_number_as_chapter_after_chapter_keyword() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();
        assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

        let result = rm.check_chapter_command("chapter");
        assert_eq!(result, None); // No navigation yet, just context set

        let result = rm.check_chapter_command("5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 5);
        assert_eq!(change.start_verse, None);
    }

    #[test]
    fn test_bare_two_numbers_as_chapter_verse() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();
        assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

        let _ = rm.check_chapter_command("chapter");

        let result = rm.check_chapter_command("5 2");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 5);
        assert_eq!(change.start_verse, Some(2));
    }

    #[test]
    fn test_spoken_numbers_in_context() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();
        assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

        let _ = rm.check_chapter_command("chapter");

        let result = rm.check_chapter_command("five");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 5);
    }

    #[test]
    fn test_context_resets_after_full_reference() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();
        assert!(rm.start(1, 1, "Genesis", 1, 1, verses));

        let _ = rm.check_chapter_command("chapter");

        let result = rm.check_chapter_command("chapter 3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }
}
