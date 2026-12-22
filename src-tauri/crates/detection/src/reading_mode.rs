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

/// Share of the current verse that must be heard before repeating it counts
/// as preaching. Readers restart a clause they tripped on mid-verse.
const ECHO_HEARD: f32 = 0.6;
/// Share of the next verse a preacher must say before Hark moves to it. By
/// then they are quoting it, and showing it is right.
const PREACH_MOVE_COVERAGE: f32 = 0.6;

/// Share of a verse that must be said to move there before anything of the current verse was
/// read. Until then the reader has only named the passage and may well be talking.
const UNREAD_MOVE_COVERAGE: f32 = 0.5;
/// Share of a later verse, said word for word, that shows the reader is on it although the first
/// verse of the chapter was never heard.
const WHOLE_VERSE_COVERAGE: f32 = 0.7;
/// Words of the current verse, or the share of it, that show it is being read.
const READ_WORDS: usize = 2;
const READ_SHARE: f32 = 0.3;

/// Share of the current verse a one-word repeat must carry to count.
const ECHO_WEIGHT: f32 = 0.1;

/// Content words of reading needed before the reader's wording is known.
const STYLE_WORDS: u32 = 8;

/// How much more of a fragment can be words the chapter doesn't use than in
/// the reader's own reading before it counts as talk, not reading.
const STYLE_MARGIN: f32 = 0.3;
/// Most a reader's share of words the chapter doesn't use can be for their
/// reading to count as word for word, once twice [`STYLE_WORDS`] are heard.
const WORD_FOR_WORD: f32 = 0.05;
/// Shares of a verse needed to move to the next one, and to skip further, on a sentence with
/// words the reader doesn't use, before twice [`STYLE_WORDS`] are heard. After one short verse,
/// "I was walking through the valley last week" is more likely talk than the reading.
const EARLY_NEXT_COVERAGE: f32 = 0.2;
const EARLY_SKIP_COVERAGE: f32 = 0.6;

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
#[expect(clippy::struct_excessive_bools, reason = "each flag is its own fact about the reading, and any mix can hold")]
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
    /// The current verse was named but nothing of it has been read yet.
    unread: bool,
    /// Nothing was read or moved to since the passage was named, so a lone number is more
    /// likely a count than a verse.
    only_named: bool,
    /// Set while a passage named as a whole chapter waits for its first verse, which nobody
    /// asked for, to be read: the words of it said in the last fragment.
    first_verse: Option<Vec<u32>>,
    /// Fragments in a row that added nothing to the current verse.
    stale: u32,
    /// The speaker has stopped reading to preach. Only a clear reading of
    /// the next verse moves, until reading picks up again.
    preaching: bool,
    /// Content words heard while reading, and how many of them the chapter
    /// doesn't use. A KJV reader uses almost none, a modern one many.
    read_words: u32,
    read_unknown: u32,
    /// A chapter asked for without a verse. It is taken on the next
    /// fragment, which often names the verse.
    pending_chapter: Option<i32>,
    /// Average verse weight in the chapter.
    average_weight: f32,
    /// Per-verse scores, reused between fragments.
    scores: Vec<f32>,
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
            bare_number_context: BareNumberContext::None,
            vocab: HashMap::new(),
            idf: Vec::new(),
            postings: Vec::new(),
            heard: Vec::new(),
            last_free: Vec::new(),
            unread: true,
            only_named: true,
            first_verse: None,
            stale: 0,
            preaching: false,
            read_words: 0,
            read_unknown: 0,
            pending_chapter: None,
            average_weight: 0.0,
            scores: Vec::new(),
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
        let verses: Vec<(i32, String)> =
            verses.into_iter().filter(|(_, text)| !text.trim().is_empty()).collect();
        let Some(start_index) = verses.iter().position(|(verse, _)| *verse == start_verse) else {
            log::warn!("[READING] {book_name} {chapter}:{start_verse} isn't in this translation");
            self.miss((book_number, chapter) != (self.book_number, self.chapter));
            return false;
        };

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
        self.unread = true;
        self.only_named = true;
        self.first_verse = None;
        self.stale = 0;
        self.preaching = false;
        self.read_words = 0;
        self.read_unknown = 0;
        self.pending_chapter = None;
        self.average_weight = average_weight;
        self.lost = false;
        true
    }

    /// The speaker named a verse that can't be opened, in another chapter when `elsewhere`. What
    /// was heard belongs to the place they left, so it takes a clear reading to pick it up again.
    fn miss(&mut self, elsewhere: bool) {
        self.bare_number_context = BareNumberContext::None;
        self.pending_chapter = None;
        self.last_free.clear();
        if elsewhere {
            self.lost = true;
            self.heard.fill(false);
            self.unread = true;
            self.preaching = true;
            if let Some(said) = &mut self.first_verse {
                said.clear();
            }
        }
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
    ///
    /// A chapter without a verse waits for the next fragment, which often
    /// names the verse, so verse 1 doesn't flash up first. Empty text leaves
    /// it waiting.
    pub fn check_chapter_command(&mut self, text: &str) -> Option<ChapterChange> {
        let lower = text.to_lowercase();
        let trimmed = lower.trim();
        if self.verses.is_empty() || trimmed.is_empty() {
            return None;
        }

        let held = self.pending_chapter.take();
        match self.parse_chapter_command(trimmed, held) {
            Some(change) if change.start_verse.is_none() => {
                self.pending_chapter = Some(change.new_chapter);
                None
            }
            Some(change) => Some(change),
            None => held.map(|new_chapter| {
                let verse = extract_verse_number(&trimmed.replace("verse verse ", "verse "));
                log::info!("[READING] Taking chapter {new_chapter}, verse {verse:?}");
                self.bare_number_context = BareNumberContext::None;
                ChapterChange {
                    book_number: self.book_number,
                    book_name: self.book_name.clone(),
                    new_chapter,
                    start_verse: verse,
                }
            }),
        }
    }

    /// `held` is the chapter waiting for its verse. A step counts from it, so
    /// "next chapter" twice moves two chapters.
    fn parse_chapter_command(&mut self, trimmed: &str, held: Option<i32>) -> Option<ChapterChange> {
        // "next chapter" and "previous chapter" are handled further down.
        let step = trimmed.contains("next") || trimmed.contains("previous");
        if !step && ["chapter", "chapter?", "chapter."].iter().any(|end| trimmed.ends_with(end)) {
            log::info!("[READING] Detected 'chapter' keyword without number - expecting chapter number next");
            self.bare_number_context = BareNumberContext::ExpectingChapter;
            return None; // No navigation yet, just set context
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

        if let Some(step) = chapter_step(trimmed) {
            if self.lost && held.is_none() {
                return None;
            }
            let new_chapter = held.unwrap_or(self.chapter) + step;
            if new_chapter < 1 {
                return None;
            }
            log::info!("[READING] Chapter step {step} detected → chapter {new_chapter}");
            return Some(ChapterChange {
                book_number: self.book_number,
                book_name: self.book_name.clone(),
                new_chapter,
                start_verse: None,
            });
        }

        // "chapter N", "chapter N verse M", or "N verse M" anywhere in the text.
        log::debug!("[READING] Attempting to extract chapter and verse from: {trimmed:?}");
        let (chapter_num, verse_num) = extract_chapter_and_verse(trimmed)?;
        log::debug!("[READING] Extracted: chapter={chapter_num}, verse={verse_num:?}");

        if chapter_num == self.chapter && verse_num.is_none() {
            log::debug!("[READING] Ignoring same chapter {chapter_num} without specific verse");
            self.lost = false;
            return None;
        }
        if verse_num.is_none() && !asks_for_chapter(trimmed, &self.book_name) {
            log::debug!("[READING] Chapter {chapter_num} is only talked of");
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
        // A new chapter is waiting for its verse, so a number said with it
        // ("chapter", then "7") must not move the old chapter.
        if self.pending_chapter.is_some() {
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
                self.hear(text);
                return Some(advance);
            }
        }

        if !self.active {
            return None;
        }

        self.follow_text(text)
    }

    /// Takes in the fragment that named the passage [`Self::start`] just loaded. Its words never
    /// move the reading, since they name the verse ("Joshua 14:12, Caleb's request"), but what
    /// they read of it counts. A `whole_chapter` asked for no verse, so its first one is
    /// returned once the reading begins: here, or on a later fragment.
    pub fn named(&mut self, said: &str, whole_chapter: bool) -> Option<ReadingAdvance> {
        self.bare_number_context = BareNumberContext::None;
        self.first_verse = whole_chapter.then(Vec::new);
        self.hear(said);
        let (ids, words, unknown) = self.word_ids(said);
        self.first_verse_read(&ids, unknown * 2 > words)
    }

    /// The first verse of a chapter named with no verse, once `ids` and the fragment before
    /// them say as much of it as a move to a new verse takes. A fragment that was mostly
    /// `talk`, words the chapter doesn't have, adds nothing to the next one.
    fn first_verse_read(&mut self, ids: &[u32], talk: bool) -> Option<ReadingAdvance> {
        let before = self.first_verse.take()?;
        let verse = self.verses.get(self.current_index)?;
        let said = |id: &&u32| ids.contains(*id) || before.contains(*id);
        let covered: f32 = verse.words.iter().filter(said).map(|&id| self.idf[id as usize]).sum();
        if verse.words.iter().filter(said).count() >= READ_WORDS.min(verse.words.len()).max(1)
            && covered >= UNREAD_MOVE_COVERAGE * verse.weight.min(self.average_weight)
        {
            return self.current();
        }
        let now = verse.words.iter().copied().filter(|id| !talk && ids.contains(id));
        self.first_verse = Some(now.collect());
        None
    }

    /// Counts what `text` says of the current verse as read, without moving. For the fragment
    /// that named the verse, which often reads its first words too.
    fn hear(&mut self, text: &str) {
        if self.verses.is_empty() {
            return;
        }
        let (ids, ..) = self.word_ids(text);
        for id in ids {
            if self.verses[self.current_index].words.contains(&id) {
                self.heard[id as usize] = true;
            }
        }
        self.unread = self.unread && !self.is_read();
        self.only_named = self.only_named && self.unread;
    }

    /// Whether enough of the current verse was heard to say it is being read.
    fn is_read(&self) -> bool {
        let words = &self.verses[self.current_index].words;
        words.iter().filter(|&&id| self.heard[id as usize]).count() >= READ_WORDS
            || self.heard_share(self.current_index) >= READ_SHARE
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
        let (ids, words, unknown) = self.word_ids(text);
        let talk = self.is_talk(words, unknown);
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
        if best > cur && beats_stay && !(self.preaching && (best > cur + 1 || talk)) {
            let target = &self.verses[best];
            let mut heard = Vec::new();
            let mut covered = 0.0;
            for &id in &target.words {
                if free.contains(&id) || self.last_free.contains(&id) {
                    heard.push(id);
                    covered += self.idf[id as usize];
                }
            }
            let matched = heard.len();
            let ready = if self.unread {
                covered >= UNREAD_MOVE_COVERAGE * target.weight.min(self.average_weight)
            } else if self.preaching {
                covered >= PREACH_MOVE_COVERAGE * target.weight
            } else if self.stale >= STALE_FRAGMENTS {
                covered >= STALE_MOVE_COVERAGE * target.weight
            } else {
                covered >= MOVE_COVERAGE[best - cur - 1] * target.weight.min(self.average_weight)
            };
            let skip = best - cur > 1;
            let foreign = self.sounds_foreign(words, unknown, if skip { 0.0 } else { STYLE_MARGIN });
            let ready = ready
                && (!foreign || {
                    let needed = if skip { EARLY_SKIP_COVERAGE } else { EARLY_NEXT_COVERAGE };
                    matched >= 2 && covered >= needed * target.weight.min(self.average_weight)
                });
            // One shared word is enough only straight after reading the
            // current verse; anywhere else it is a coincidence. Skipping
            // verses takes three, and so does moving while preaching.
            let enough = if skip || self.preaching {
                matched >= 3.min(target.words.len())
            } else {
                matched >= 2 || self.stale == 0 && !self.unread
            };
            if ready && enough && self.first_verse.is_some() {
                let whole = unknown == 0 && covered >= WHOLE_VERSE_COVERAGE * target.weight;
                if !whole {
                    return self.first_instead(if unknown == 0 { free } else { Vec::new() });
                }
            }
            if ready && enough {
                // Moving while preaching stays careful until the new verse
                // is read on.
                let preaching = self.preaching;
                self.note_reading(words, unknown, preaching);
                let advance = self.advance_to(best);
                self.preaching = preaching;
                self.unread = false;
                for id in heard {
                    self.heard[id as usize] = true;
                }
                return advance;
            }
        }

        self.settle(
            &ids,
            fresh,
            stay,
            if best > cur { score } else { 0.0 },
            (words, unknown),
            talk,
        );
        self.last_free = free;
        self.first_verse_read(&ids, unknown * 2 > words)
    }

    /// The first verse, when a chapter named with no verse is met on some words of a later one,
    /// which is often still talk about it. A later verse read out whole is followed instead: the
    /// reader's first line was missed. `read` is what was said word for word, which counts
    /// towards the later verse on the next line.
    fn first_instead(&mut self, read: Vec<u32>) -> Option<ReadingAdvance> {
        self.first_verse = None;
        self.last_free = read;
        self.lost = false;
        self.last_match_time = Instant::now();
        self.current()
    }

    /// Marks what was heard of the current verse when nothing moved, and
    /// notes whether the speaker is reading or preaching.
    fn settle(
        &mut self,
        ids: &[u32],
        fresh: f32,
        stay: f32,
        ahead: f32,
        (words, unknown): (u32, u32),
        talk: bool,
    ) {
        let cur = self.current_index;
        let repeated: u32 = ids
            .iter()
            .map(|id| u32::from(self.verses[cur].words.contains(id)))
            .sum();
        // A fragment of stopwords alone ("And.") has no words to repeat.
        let echo = self.is_echo(fresh, stay, ahead, repeated, words > 0 && repeated >= words);
        let mut fresh_words = 0;
        for &id in ids {
            if self.verses[cur].words.contains(&id) {
                fresh_words += u32::from(!self.heard[id as usize]);
                self.heard[id as usize] = true;
            }
        }
        self.unread = self.unread && !self.is_read();
        self.only_named = self.only_named && self.unread;
        self.lost = self.lost && self.heard_share(cur) < UNREAD_MOVE_COVERAGE;
        // Any new word of the current verse means it is still being read.
        // Preaching repeats words already heard. After preaching, reading
        // shows as two new words, or new words with nothing from outside.
        if fresh > 0.0 {
            self.stale = 0;
            self.last_match_time = Instant::now();
            if !talk && (fresh_words >= 2 || !self.preaching || repeated >= words) {
                self.note_reading(words, unknown, self.preaching);
                self.preaching = false;
            }
        } else {
            self.stale = self.stale.saturating_add(1);
        }
        // Talk after a word-for-word reading also means it has stopped. A
        // modern reader's own wording looks too much like talk to tell.
        if echo || (talk && fresh == 0.0 && self.word_for_word()) {
            self.preaching = true;
        }
    }

    /// Repeating the verse already read means the reading has stopped. It
    /// takes two of its words, a good share of it, or a fragment made only
    /// of its words. One common word like "God" is not a repeat.
    fn is_echo(&self, fresh: f32, stay: f32, ahead: f32, repeated: u32, only_verse: bool) -> bool {
        let cur = self.current_index;
        fresh == 0.0
            && (stay > ahead || (only_verse && stay >= ahead))
            && self.heard_share(cur) >= ECHO_HEARD
            && (repeated >= 2 || only_verse || stay >= ECHO_WEIGHT * self.verses[cur].weight)
    }

    /// Share of the current verse's weight heard so far.
    fn heard_share(&self, index: usize) -> f32 {
        let verse = &self.verses[index];
        let heard: f32 = verse
            .words
            .iter()
            .filter(|&&id| self.heard[id as usize])
            .map(|&id| self.idf[id as usize])
            .sum();
        heard / verse.weight.max(f32::EPSILON)
    }

    /// Counts a fragment's words toward the reader's wording, unless it was
    /// said while preaching.
    fn note_reading(&mut self, words: u32, unknown: u32, preaching: bool) {
        if !preaching {
            self.read_words += words;
            self.read_unknown += unknown;
        }
    }

    /// True when a fragment uses far more words the chapter doesn't than
    /// the reader does, so it is talk about the passage, not reading.
    fn is_talk(&self, words: u32, unknown: u32) -> bool {
        if self.read_words < STYLE_WORDS || words < 3 {
            return false;
        }
        #[expect(clippy::cast_precision_loss, reason = "word counts are small")]
        let share = unknown as f32 / words as f32;
        share > self.usual_unknown() + STYLE_MARGIN
    }

    /// True when, before the reader's wording is well known, a fragment has a share of words the
    /// chapter doesn't use more than `margin` above what they have read so far.
    fn sounds_foreign(&self, words: u32, unknown: u32, margin: f32) -> bool {
        if self.read_words >= 2 * STYLE_WORDS || words < 3 {
            return false;
        }
        let usual = if self.read_words < STYLE_WORDS { 0.0 } else { self.usual_unknown() };
        #[expect(clippy::cast_precision_loss, reason = "word counts are small")]
        let share = unknown as f32 / words as f32;
        share > usual + margin
    }

    /// True when the reader reads the chapter's own words, so talk stands out.
    fn word_for_word(&self) -> bool {
        self.read_words >= 2 * STYLE_WORDS && self.usual_unknown() <= WORD_FOR_WORD
    }

    /// Share of the reader's words the chapter doesn't use.
    fn usual_unknown(&self) -> f32 {
        #[expect(clippy::cast_precision_loss, reason = "word counts are small")]
        let share = self.read_unknown as f32 / self.read_words.max(1) as f32;
        share
    }

    /// Distinct chapter word ids in `text`, with how many content words it
    /// had and how many of those the chapter doesn't use. A word another
    /// translation uses in its place counts as the chapter's word.
    fn word_ids(&self, text: &str) -> (Vec<u32>, u32, u32) {
        let mut ids = Vec::new();
        let (mut words, mut unknown) = (0, 0);
        for stem in content_stems(text) {
            words += 1;
            let mut found = false;
            let direct = self.vocab.get(&stem).copied();
            let others = if direct.is_some() {
                None
            } else {
                same_words().get(&stem)
            };
            for id in direct.into_iter().chain(
                others
                    .into_iter()
                    .flatten()
                    .filter_map(|w| self.vocab.get(w).copied()),
            ) {
                found = true;
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
            unknown += u32::from(!found);
        }
        (ids, words, unknown)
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
                    log::warn!("[READING] Verse {num} not found in loaded verses");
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
        // A lone number while preaching, or straight after the passage was named, is more
        // likely an answer or a count than a verse. "Verse N" still works.
        let talking = self.preaching || self.only_named || self.stale >= STALE_FRAGMENTS;
        let named = cleaned.contains("verse");
        if talking && !named {
            return None;
        }

        for (idx, v) in self.verses.iter().enumerate() {
            if v.verse_number == verse_num {
                // Readers say the number of the verse they come to. Any other lone number is
                // an answer or a count.
                if !named && idx != self.current_index + 1 {
                    return None;
                }
                log::info!("[READING] Verse number reference detected: verse {verse_num}");
                return self.advance_to(idx);
            }
        }

        None
    }

    /// Moves to the verse at `index` and returns the advance event.
    fn advance_to(&mut self, index: usize) -> Option<ReadingAdvance> {
        self.verses.get(index)?;
        if let Some(old) = self.verses.get(self.current_index) {
            for &id in &old.words {
                self.heard[id as usize] = false;
            }
        }
        self.current_index = index;
        self.last_match_time = Instant::now();
        self.last_free.clear();
        self.unread = true;
        self.only_named = false;
        self.first_verse = None;
        self.stale = 0;
        self.preaching = false;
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

/// +1 for "next chapter" and -1 for "previous chapter", said on their own
/// or after words like "sorry" or "let's go to the". "We'll read that in
/// the next chapter" is not a command.
fn chapter_step(text: &str) -> Option<i32> {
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
fn asks_for_chapter(text: &str, book: &str) -> bool {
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
fn extract_chapter_and_verse(text: &str) -> Option<(i32, Option<i32>)> {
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

/// Words that mean the same thing across Bible translations, mostly the KJV
/// word and its modern ones, plus irregular forms the stemmer can't join. A
/// word the chapter doesn't use counts as any word in its group that it does.
#[rustfmt::skip]
const SAME_WORDS: &[&str] = &[
    // Irregular forms.
    "come came", "go goeth goes going went gone", "see seeth saw seen sees",
    "take taketh took taken", "give giveth gave given", "know knoweth knew known",
    "arise arose rise rose risen", "find found", "fall fell fallen", "bring brought",
    "sit sat", "stand stood", "write wrote written", "eat ate eaten", "drink drank",
    "run ran", "tell told", "hear heard heareth hearken listen", "think thought",
    "seek sought", "send sent", "lead led", "hold held", "speak spake spoke spoken",
    "say saith said", "slay slew slain kill", "smite smote strike struck hit",
    "awake awoke wake woke awaken", "man men", "woman women", "child children",
    "foot feet", "tooth teeth", "loaf loaves", "brethren brother", "ever forever",
    "israel israelites",
    // A word and its noun in "-th", which a modern reading swaps for the other. Closed.
    "broad breadth", "long length", "deep depth", "high height", "wide width",
    "strong strength", "true truth", "young youth", "warm warmth", "grow growth",
    // KJV and modern words.
    "ship boat", "pillow cushion", "master teacher rabbi", "perish drown die starve",
    "cease stop drop", "afraid fear fearful terrified frightened scared", "swine pig hog",
    "husk pod", "substance wealth property estate", "portion share", "goods property",
    "riotous wild reckless", "belly stomach", "servant slave worker", "bread food meat",
    "behold look lo", "beseech urge appeal beg plead", "mercy merciful compassion",
    "acceptable pleasing", "service worship", "prove test discern approve",
    "dwell live abide remain", "tarry wait stay", "hill mountain", "keep watch guard protect preserve",
    "evil harm", "wicked evil ungodly", "suffer let allow", "moved slip", "mourn grieve sorrow",
    "weep wept cry", "meek humble gentle", "meekness humility gentleness", "hunger hungry",
    "thirst thirsty", "fill satisfy", "obtain receive", "revile insult", "candle lamp",
    "candlestick lampstand", "bushel bowl basket", "savour saltiness taste", "trodden trample",
    "firmament expanse sky vault dome", "divide separate split", "void empty", "hover move",
    "herb plant vegetation", "yield bear produce", "fowl bird", "whale creature",
    "creep crawl", "cattle livestock", "beast animal", "dominion rule reign govern",
    "multiply increase", "replenish fill", "salvation deliverance rescue", "shew show",
    "rod staff", "stretch reach", "honour honor glory", "lame crippled cripple",
    "alms money", "leap jump", "longsuffering patience patient", "gentleness kindness",
    "temperance control", "affection passion", "lust desire", "armour armor",
    "wiles schemes", "wrestle struggle", "principality ruler", "power authority",
    "wickedness evil", "withstand resist", "loins waist", "gird belt", "shod fitted",
    "preparation readiness", "quench extinguish", "fiery flaming", "dart arrow",
    "compass surround", "beset entangle", "patience perseverance endurance",
    "despise scorn", "contradiction opposition hostility", "faint weary",
    "exalt lift", "due proper", "care anxiety worry", "vigilant alert watchful",
    "adversary enemy", "affliction suffering", "verily truly", "wherefore why",
    "straightway immediately", "wroth angry furious", "astonished amazed",
    "multitude crowd", "publican tax", "raiment clothes clothing garment",
    "strait narrow", "charity love", "tidings news", "kine cow", "ass donkey",
    "serpent snake", "sepulchre tomb", "iniquity sin guilt", "transgression sin rebellion",
    "trespass sin", "ghost spirit", "comforter advocate helper counselor",
    "harlot prostitute", "husbandman farmer tenant", "labourer laborer worker",
    "steward manager", "host army almighty", "encamp camp", "lovingkindness love",
    "hinder stern", "tribulation trouble suffering", "rejoice glory boast celebrate",
    "weary tired", "rebuke order", "mighty power", "slothful lazy", "chide accuse",
];

/// For each stem in [`SAME_WORDS`], the stems that can stand in for it.
fn same_words() -> &'static HashMap<String, Vec<String>> {
    static SAME: std::sync::OnceLock<HashMap<String, Vec<String>>> = std::sync::OnceLock::new();
    SAME.get_or_init(|| {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for group in SAME_WORDS {
            let stems: Vec<String> = group.split(' ').map(stem).collect();
            for word in &stems {
                let others = map.entry(word.clone()).or_default();
                for other in &stems {
                    if other != word && !others.contains(other) {
                        others.push(other.clone());
                    }
                }
            }
        }
        map
    })
}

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
    // "cried", "cries" and "criest" all give "cry".
    if let Some(rest) = word
        .strip_suffix("ies")
        .or_else(|| word.strip_suffix("ied"))
        .filter(|r| r.len() >= 2)
    {
        base = format!("{rest}y");
    } else {
        for suffix in ["eth", "est", "ing", "ed", "es", "s"] {
            if let Some(rest) = word.strip_suffix(suffix).filter(|r| keep(r)) {
                if suffix == "s" && (rest.ends_with('s') || rest.ends_with('u')) {
                    break;
                }
                base = rest.to_string();
                if (suffix == "eth" || suffix == "est") && base.ends_with('i') {
                    base.pop();
                    base.push('y');
                }
                // "stopped" and "running" give "stop" and "run".
                let bytes = base.as_bytes();
                let n = bytes.len();
                if (suffix == "ed" || suffix == "ing")
                    && n >= 4
                    && bytes[n - 1] == bytes[n - 2]
                    && !b"lsz".contains(&bytes[n - 1])
                {
                    base.pop();
                }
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
mod tests;
