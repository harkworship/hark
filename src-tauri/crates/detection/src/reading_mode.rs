use std::collections::HashMap;
use std::time::Instant;

use serde::Serialize;

use crate::direct::parser::number_prefix;

/// Reading mode pauses after this many milliseconds without a verse match.
/// The verses stay loaded so it can pick up again.
const READING_MODE_TIMEOUT_MS: u128 = 180_000;

/// How far ahead a reading can jump without a spoken command.
const MAX_JUMP: usize = 5;

/// How far back a verse still competes. A fragment that fits an earlier verse
/// better is the reader repeating it, not moving on.
const LOOK_BACK: usize = 3;

/// Share of a verse's weight the last two fragments must cover to move there,
/// by how many verses ahead it is. Further jumps need more. Long verses count
/// as the chapter's average, so their first clause is enough.
const MOVE_COVERAGE: [f32; MAX_JUMP] = [0.15, 0.25, 0.35, 0.45, 0.45];

/// After this many fragments in a row that add nothing to the current verse,
/// the speaker is probably preaching, not reading.
const STALE_FRAGMENTS: u32 = 3;

/// Share of the whole verse needed to move while preaching.
const STALE_MOVE_COVERAGE: f32 = 0.5;

#[derive(Debug, Clone)]
struct LoadedVerse {
    verse_number: i32,
    text: String,
    /// Distinct content word ids, into the chapter's vocabulary.
    words: Vec<u32>,
    /// Sum of the words' rarity weights.
    weight: f32,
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
    /// verse 1.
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
    bare_number_context: BareNumberContext,
    /// Content word stem to id, for this chapter.
    vocab: HashMap<String, u32>,
    /// Rarity weight of each word id within the chapter.
    idf: Vec<f32>,
    /// Verse indices that hold each word id.
    postings: Vec<Vec<u16>>,
    /// Word ids of the current verse already heard. A word heard again is
    /// evidence for a later verse, not more of this one.
    heard: Vec<bool>,
    /// Word ids from the last fragment that the current verse didn't explain.
    /// A verse split across two fragments adds up.
    last_free: Vec<u32>,
    /// Fragments in a row that added nothing to the current verse.
    stale: u32,
    /// Average verse weight in the chapter.
    average_weight: f32,
    /// Per-verse scores, reused between fragments.
    scores: Vec<f32>,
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
            bare_number_context: BareNumberContext::None,
            vocab: HashMap::new(),
            idf: Vec::new(),
            postings: Vec::new(),
            heard: Vec::new(),
            last_free: Vec::new(),
            stale: 0,
            average_weight: 0.0,
            scores: Vec::new(),
        }
    }

    /// Activates reading mode at `start_verse`.
    ///
    /// `verses` holds `(verse_number, verse_text)` pairs for the whole
    /// chapter, in `translation_id`. If `start_verse` is missing, the cursor
    /// starts at the first verse.
    pub fn start(
        &mut self,
        translation_id: i64,
        book_number: i32,
        book_name: &str,
        chapter: i32,
        start_verse: i32,
        verses: Vec<(i32, String)>,
    ) {
        // Keep the whole chapter so "verse N" can also go backward.
        let mut vocab: HashMap<String, u32> = HashMap::new();
        let mut postings: Vec<Vec<u16>> = Vec::new();
        let mut loaded: Vec<LoadedVerse> = Vec::with_capacity(verses.len());
        for (index, (verse_number, text)) in verses.into_iter().enumerate() {
            let index = u16::try_from(index).unwrap_or(u16::MAX);
            let mut words = Vec::new();
            for stem in content_stems(&text) {
                let next_id = u32::try_from(vocab.len()).unwrap_or(u32::MAX);
                let id = *vocab.entry(stem).or_insert(next_id);
                if id == next_id {
                    postings.push(Vec::new());
                }
                if !words.contains(&id) {
                    words.push(id);
                    postings[id as usize].push(index);
                }
            }
            loaded.push(LoadedVerse { verse_number, text, words, weight: 0.0 });
        }
        // Rare words in the chapter say more about which verse is being read.
        #[expect(clippy::cast_precision_loss, reason = "verse counts are small")]
        let idf: Vec<f32> = postings
            .iter()
            .map(|p| (1.0 + loaded.len() as f32 / p.len() as f32).ln())
            .collect();
        for verse in &mut loaded {
            verse.weight = verse.words.iter().map(|&id| idf[id as usize]).sum();
        }
        #[expect(clippy::cast_precision_loss, reason = "verse counts are small")]
        let average_weight = loaded.iter().map(|v| v.weight).sum::<f32>() / loaded.len().max(1) as f32;

        if loaded.is_empty() {
            log::warn!("[READING] No verses loaded for {book_name} {chapter}:{start_verse}");
            return;
        }

        let start_index = loaded
            .iter()
            .position(|v| v.verse_number == start_verse)
            .unwrap_or(0);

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
        self.heard = vec![false; vocab.len()];
        self.vocab = vocab;
        self.idf = idf;
        self.postings = postings;
        self.last_free.clear();
        self.stale = 0;
        self.average_weight = average_weight;
    }

    pub fn is_active(&self) -> bool {
        self.active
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
        self.last_free.clear();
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
                                start_verse: Some(1),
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

        self.follow_text(text)
    }

    /// Matches a fragment against the verses around the current one and
    /// moves when it is clearly reading a later verse.
    ///
    /// Each content word is weighted by how rare it is in the chapter. Words
    /// of the current verse not heard yet belong to it. Every other word is
    /// evidence for the verses that contain it. The best verse nearby must be
    /// ahead and cover enough of itself over the last two fragments, more the
    /// further it jumps, and much more once the speaker has stopped reading.
    fn follow_text(&mut self, text: &str) -> Option<ReadingAdvance> {
        let ids = self.word_ids(text);
        let cur = self.current_index;
        let lo = cur.saturating_sub(LOOK_BACK);
        let hi = (cur + MAX_JUMP).min(self.verses.len() - 1);

        self.scores.clear();
        self.scores.resize(hi - lo + 1, 0.0);
        let mut fresh = 0.0;
        // Weight of every current-verse word, heard or not. Preaching
        // repeats the verse just read, so a move must beat this too.
        let mut stay = 0.0;
        let mut free = Vec::with_capacity(ids.len());
        for &id in &ids {
            let weight = self.idf[id as usize];
            if self.verses[cur].words.contains(&id) {
                stay += weight;
                if !self.heard[id as usize] {
                    fresh += weight;
                    continue;
                }
            }
            free.push(id);
            for &v in &self.postings[id as usize] {
                let v = v as usize;
                if v != cur && (lo..=hi).contains(&v) {
                    self.scores[v - lo] += weight;
                }
            }
        }
        self.scores[cur - lo] = fresh;

        // Best verse, ties going to the current one, then the nearest ahead,
        // then the nearest behind.
        let rank = |v: usize| if v >= cur { v - cur } else { MAX_JUMP + cur - v };
        let best = (lo..=hi)
            .max_by(|&a, &b| {
                self.scores[a - lo]
                    .partial_cmp(&self.scores[b - lo])
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| rank(b).cmp(&rank(a)))
            })
            .unwrap_or(cur);

        // A verse made only of words the current one also has can still be
        // next, but only straight after reading.
        let score = self.scores[best - lo];
        let beats_stay = score > stay || (self.stale == 0 && score > 0.0 && score >= stay);
        if best > cur && beats_stay {
            let target = &self.verses[best];
            let mut matched = 0;
            let mut covered = 0.0;
            for &id in &target.words {
                if free.contains(&id) || self.last_free.contains(&id) {
                    matched += 1;
                    covered += self.idf[id as usize];
                }
            }
            let ready = if self.stale >= STALE_FRAGMENTS {
                covered >= STALE_MOVE_COVERAGE * target.weight
            } else {
                covered >= MOVE_COVERAGE[best - cur - 1] * target.weight.min(self.average_weight)
            };
            // One shared word is enough only straight after reading the
            // current verse; anywhere else it is a coincidence. Skipping
            // verses takes three.
            let enough = if best - cur > 1 {
                matched >= 3
            } else {
                matched >= 2 || self.stale == 0
            };
            if ready && enough {
                let heard: Vec<u32> = target
                    .words
                    .iter()
                    .copied()
                    .filter(|id| free.contains(id) || self.last_free.contains(id))
                    .collect();
                let advance = self.advance_to(best);
                for id in heard {
                    self.heard[id as usize] = true;
                }
                return advance;
            }
        }

        for &id in &ids {
            if self.verses[cur].words.contains(&id) {
                self.heard[id as usize] = true;
            }
        }
        // Any new word of the current verse means it is still being read.
        // Preaching repeats words already heard.
        if fresh > 0.0 {
            self.stale = 0;
            self.last_match_time = Instant::now();
        } else {
            self.stale = self.stale.saturating_add(1);
        }
        self.last_free = free;
        None
    }

    /// Distinct chapter word ids in `text`. Words the chapter doesn't use
    /// can't point at a verse, so they are dropped.
    fn word_ids(&self, text: &str) -> Vec<u32> {
        let mut ids = Vec::new();
        for stem in content_stems(text) {
            if let Some(&id) = self.vocab.get(&stem) {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
        ids
    }

    /// Handles verse navigation commands:
    /// - "verse three" or "verse 4" jumps to that verse.
    /// - "next" or "next verse" moves forward one.
    /// - "previous verse" or "go back" moves back one.
    /// - A bare number after a chapter change jumps to that verse.
    fn check_verse_number_reference(&mut self, text: &str) -> Option<ReadingAdvance> {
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

        let command = command_words(trimmed);
        if matches!(command.as_str(), "next" | "next verse" | "next one" | "the next verse" | "the next one") {
            let next_idx = self.current_index + 1;
            if next_idx < self.verses.len() {
                log::info!("[READING] 'Next' command detected");
                return self.advance_to(next_idx);
            }
            return None;
        }

        if matches!(command.as_str(), "previous verse" | "previous one" | "the previous verse" | "go back") {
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
        // A lone number while preaching is more likely an answer or a count
        // than a verse. "Verse N" still works.
        if self.stale >= STALE_FRAGMENTS && !cleaned.contains("verse") {
            return None;
        }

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
        let verse = self.verses.get(index)?;
        let verse_number = verse.verse_number;
        let verse_text = verse.text.clone();

        if let Some(old) = self.verses.get(self.current_index) {
            for &id in &old.words {
                self.heard[id as usize] = false;
            }
        }
        self.current_index = index;
        self.last_match_time = Instant::now();
        self.last_free.clear();
        self.stale = 0;

        let reference = format!("{} {}:{verse_number}", self.book_name, self.chapter);
        log::info!("[READING] Advanced to: {reference}");

        Some(ReadingAdvance {
            translation_id: self.translation_id,
            book_number: self.book_number,
            book_name: self.book_name.clone(),
            chapter: self.chapter,
            verse: verse_number,
            verse_text,
            reference,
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
fn command_words(text: &str) -> String {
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

    // No "chapter" keyword, as in "3 verse 5". "verse" must follow the
    // number straight away, or "1 Corinthians 13 verse 4" reads as 1:4.
    if let Some((chapter, rest_after_number)) = parse_number_and_rest(text) {
        log::debug!("[EXTRACT] Number-first pattern: chapter={}, rest: {:?}", chapter, rest_after_number);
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
fn parse_number_and_rest(text: &str) -> Option<(i32, &str)> {
    number_prefix(text)
}

/// Words that say nothing about which verse is being read: function words,
/// KJV pronouns and helpers, and the commonest verbs.
const STOPWORDS: &[&str] = &[
    "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "art", "as", "at",
    "be", "because", "been", "but", "by", "can", "could", "did", "do", "does", "doth", "don't",
    "for", "from", "had", "has", "hast", "hath", "have", "he", "her", "him", "himself", "his",
    "how", "i", "if", "in", "into", "is", "it", "its", "let's", "me", "mine", "my", "no", "nor",
    "not", "now", "o", "of", "oh", "on", "or", "our", "ours", "shall", "shalt", "she", "should",
    "so", "than", "that", "the", "thee", "their", "them", "then", "there", "these", "they",
    "thine", "this", "those", "thou", "thy", "to", "unto", "upon", "us", "was", "we", "were",
    "what", "when", "which", "who", "whom", "will", "wilt", "with", "would", "ye", "you",
    "your", "yours",
];

/// Content word stems of `text`, in order, repeats included.
fn content_stems(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '\u{2019}'))
        .filter_map(|raw| {
            let word = raw.trim_matches(|c| c == '\'' || c == '\u{2019}').to_lowercase().replace('\u{2019}', "'");
            if word.len() < 2 || STOPWORDS.contains(&word.as_str()) {
                return None;
            }
            let word = word.strip_suffix("'s").unwrap_or(&word).replace('\'', "");
            Some(stem(&word))
        })
}

/// A rough stem that lets KJV and modern forms meet: "maketh", "makes" and
/// "make" all give "mak"; "enemies" and "enemy" give "enemy".
fn stem(word: &str) -> String {
    let keep = |rest: &str| rest.len() >= 3;
    let mut base = word.to_string();
    if let Some(rest) = word.strip_suffix("ies").filter(|r| keep(r)) {
        base = format!("{rest}y");
    } else {
        for suffix in ["eth", "est", "ing", "ed", "es", "s"] {
            if let Some(rest) = word.strip_suffix(suffix).filter(|r| keep(r)) {
                if suffix == "s" && (rest.ends_with('s') || rest.ends_with('u')) {
                    break;
                }
                base = rest.to_string();
                break;
            }
        }
    }
    if base.len() > 3 && base.ends_with('e') {
        base.pop();
    }
    base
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

        rm.start(1, 44, "Acts", 15, 28, sample_verses());
        assert!(rm.is_active());
        assert_eq!(rm.current_verse(), Some(28));
    }

    #[test]
    fn test_advance_on_next_verse_match() {
        let mut rm = ReadingMode::new();

        rm.start(1, 44, "Acts", 15, 28, sample_verses());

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
        rm.start(3, 44, "Acts", 15, 28, sample_verses());
        let advance = rm
            .check_transcript("that ye abstain from meats offered to idols and from blood and from things strangled and from fornication")
            .unwrap();
        assert_eq!(advance.translation_id, 3);
    }

    #[test]
    fn test_deactivate() {
        let mut rm = ReadingMode::new();

        rm.start(1, 44, "Acts", 15, 28, sample_verses());
        assert!(rm.is_active());
        rm.deactivate();
        assert!(!rm.is_active());
    }

    #[test]
    fn test_no_match_returns_none() {
        let mut rm = ReadingMode::new();

        rm.start(1, 44, "Acts", 15, 28, sample_verses());

        let r = rm.check_transcript("the weather is nice today and I like coffee");
        assert!(r.is_none());
    }

    #[test]
    fn kjv_and_modern_forms_share_a_stem() {
        for group in [
            &["maketh", "makes", "make"][..],
            &["cometh", "comes", "come", "coming"],
            &["leadeth", "leads", "lead"],
            &["enemies", "enemy"],
            &["condemned", "condemn"],
            &["waters", "water"],
        ] {
            let stems: Vec<String> = group.iter().map(|w| stem(w)).collect();
            assert!(stems.iter().all(|s| *s == stems[0]), "{group:?} gave {stems:?}");
        }
        assert_eq!(stem("thing"), "thing");
        assert_eq!(stem("darkness"), "darkness");
    }

    #[test]
    fn stopwords_and_possessives_drop_out() {
        let stems: Vec<String> = content_stems("For his name's sake, I shall not want.").collect();
        assert_eq!(stems, vec!["nam", "sak", "want"]);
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

    fn psalm_103() -> Vec<(i32, String)> {
        [
            "Bless the Lord, O my soul: and all that is within me, bless his holy name.",
            "Bless the Lord, O my soul, and forget not all his benefits:",
            "Who forgiveth all thine iniquities; who healeth all thy diseases;",
            "Who redeemeth thy life from destruction; who crowneth thee with lovingkindness and tender mercies;",
            "Who satisfieth thy mouth with good things; so that thy youth is renewed like the eagle\u{2019}s.",
            "The Lord executeth righteousness and judgment for all that are oppressed.",
            "He made known his ways unto Moses, his acts unto the children of Israel.",
            "The Lord is merciful and gracious, slow to anger, and plenteous in mercy.",
            "He will not always chide: neither will he keep his anger for ever.",
            "He hath not dealt with us after our sins; nor rewarded us according to our iniquities.",
            "For as the heaven is high above the earth, so great is his mercy toward them that fear him.",
            "As far as the east is from the west, so far hath he removed our transgressions from us.",
        ]
        .iter()
        .zip(1..)
        .map(|(text, verse)| (verse, text.to_string()))
        .collect()
    }

    /// Feeds fragments in order and checks where each one leaves the reading.
    fn follow(start: i32, steps: &[(&str, Option<i32>)]) {
        let mut rm = ReadingMode::new();
        rm.start(1, 19, "Psalms", 103, start, psalm_103());
        for (text, want) in steps {
            let got = rm.check_transcript(text).map(|advance| advance.verse);
            assert_eq!(got, *want, "after {text:?}");
        }
    }

    #[test]
    fn follows_kjv_modern_wording_a_skip_and_next_one() {
        follow(
            1,
            &[
                ("Bless the Lord O my soul and all that is within me", None),
                ("bless his holy name", None),
                ("Bless the Lord, O my soul, and forget not all his benefits", Some(2)),
                ("who forgives all your sins and heals all your diseases", Some(3)),
                ("who redeems your life from the pit", Some(4)),
                ("and crowns you with love and compassion", None),
                ("The Lord executeth righteousness and judgment for all that are oppressed", Some(6)),
                ("Next one.", Some(7)),
                ("The Lord is merciful and gracious, slow to anger", Some(8)),
                ("and plenteous in mercy.", None),
            ],
        );
    }

    #[test]
    fn preaching_after_the_reading_stays_put() {
        follow(
            8,
            &[
                ("The Lord is merciful and gracious, slow to anger, and plenteous in mercy.", None),
                ("Slow to anger.", None),
                ("Aren't you glad he does not stay angry with you?", None),
                ("He does not hold a grudge forever.", None),
                ("He does not treat us as our sins deserve.", None),
                ("One thing I know.", None),
                ("Three times Peter denied him, and three times he was restored.", None),
                ("Fear him, and you will find mercy.", None),
                ("Our sins are gone, church.", None),
            ],
        );
    }

    #[test]
    fn a_number_starting_a_sentence_is_not_a_verse() {
        assert_eq!(extract_verse_number("one thing alone may not look good"), None);
        assert_eq!(extract_verse_number("three things i want to tell you"), None);
        assert_eq!(extract_verse_number("first, not second"), None);
        assert_eq!(extract_verse_number("first five"), Some(5));
    }

    #[test]
    fn spoken_next_and_back_commands() {
        let verses: Vec<(i32, String)> = (1..=10).map(|i| (i, format!("Verse {i} text."))).collect();
        for (said, want) in [
            ("Next one.", Some(4)),
            ("Okay, next verse please.", Some(4)),
            ("The next verse.", Some(4)),
            ("Go back.", Some(2)),
            ("Previous one.", Some(2)),
            ("Next, we pray.", None),
        ] {
            let mut rm = ReadingMode::new();
            rm.start(1, 1, "Genesis", 5, 3, verses.clone());
            assert_eq!(rm.check_transcript(said).map(|a| a.verse), want, "{said}");
        }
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

        rm.start(1, 1, "Genesis", 5, 6, verses);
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

        rm.start(1, 44, "Acts", 15, 28, verses);
        assert_eq!(rm.current_verse(), Some(28));
    }

    #[test]
    fn test_chapter_command_detected() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 5, 1, vec![(1, "In the beginning.".to_string())]);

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
        rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]);

        let result = rm.check_chapter_command("let's go to chapter 8");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 8);
    }

    #[test]
    fn test_chapter_command_same_chapter_ignored() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]);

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
        rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]);

        let result = rm.check_chapter_command("next chapter");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 6);
    }

    #[test]
    fn test_previous_chapter_command() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 5, 1, vec![(1, "Text.".to_string())]);

        let result = rm.check_chapter_command("previous chapter");
        assert!(result.is_some());
        assert_eq!(result.unwrap().new_chapter, 4);
    }

    #[test]
    fn test_previous_chapter_at_chapter_1() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 1, 1, vec![(1, "Text.".to_string())]);

        let result = rm.check_chapter_command("previous chapter");
        assert_eq!(result, None);
    }

    #[test]
    fn test_chapter_verse_command() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]);

        let result = rm.check_chapter_command("chapter 3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }

    #[test]
    fn test_number_verse_command() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]);

        let result = rm.check_chapter_command("3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }

    #[test]
    fn test_spoken_chapter_verse_command() {
        let mut rm = ReadingMode::new();
        rm.start(1, 1, "Genesis", 1, 1, vec![(1, "In the beginning.".to_string())]);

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
        assert_eq!(extract_chapter_and_verse("3, verse 5"), Some((3, Some(5))));
        assert_eq!(extract_chapter_and_verse("1 corinthians 13 verse 4."), None);
        assert_eq!(extract_chapter_and_verse("2 timothy 3 verse 16"), None);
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
        rm.start(1, 1, "Genesis", 1, 1, verses);

        let result = rm.check_chapter_command("chapter");
        assert_eq!(result, None); // No navigation yet, just context set

        let result = rm.check_chapter_command("5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 5);
        assert_eq!(change.start_verse, Some(1));
    }

    #[test]
    fn test_bare_two_numbers_as_chapter_verse() {
        let mut rm = ReadingMode::new();
        let verses: Vec<(i32, String)> = (1..=10)
            .map(|i| (i, format!("Verse {i} text.")))
            .collect();
        rm.start(1, 1, "Genesis", 1, 1, verses);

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
        rm.start(1, 1, "Genesis", 1, 1, verses);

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
        rm.start(1, 1, "Genesis", 1, 1, verses);

        let _ = rm.check_chapter_command("chapter");

        let result = rm.check_chapter_command("chapter 3 verse 5");
        assert!(result.is_some());
        let change = result.unwrap();
        assert_eq!(change.new_chapter, 3);
        assert_eq!(change.start_verse, Some(5));
    }
}
