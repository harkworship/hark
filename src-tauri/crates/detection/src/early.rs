//! Early quote cards. The end-of-sentence search waits for a full stop, a
//! pause or three quiet seconds, and a preacher can run on long past the quote.
//! This looks at the words heard so far and finds a run of them that fits one
//! verse word for word. Only the FTS5 phrase index is asked; no vector search
//! runs on half a sentence.
//!
//! An early card is never sure: it stays under the 0.80 auto-queue line, so it
//! can't join the schedule or reach the room. The end-of-sentence search still
//! runs on the whole sentence and can make the same verse sure. [`SentQuotes`]
//! keeps the two from showing one verse twice.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use hark_bible::distinct_significant_word_count;

use crate::direct::books::BOOKS;
use crate::hybrid::QUOTE_SHORT_CONFIDENCE;
use crate::merger::MergedDetection;
use crate::types::{Detection, DetectionSource, VerseRef};

/// A verse as (book, chapter, verse).
pub type VerseKey = (i32, i32, i32);

/// Fewest different significant words a short run must hold to show early.
/// Three let plain talk through, such as "sat down and taught them" (John 8:2
/// alone holds it) or "a good name is better" (Ecclesiastes 7:1, said of
/// Proverbs 22:1).
pub const EARLY_MIN_DISTINCT: usize = 4;

/// A run this many words long may show with three different significant
/// words. "In the beginning was the Word, and the Word was with God" has three.
pub const EARLY_LONG_RUN: usize = 8;

/// Fewest different significant words any early card holds.
const LONG_RUN_DISTINCT: usize = 3;

/// Confidence of an early card, the same as a short phrase quote's. It is under
/// the 0.80 auto-queue line, so an early card is never sure.
pub const EARLY_CONFIDENCE: f64 = QUOTE_SHORT_CONFIDENCE;

/// Shortest wait between two early searches.
pub const EARLY_GAP: Duration = Duration::from_millis(400);

/// How long a verse sent by either search counts as already on the list.
pub const SENT_FOR: Duration = Duration::from_secs(30);

/// How many of the latest words are looked at. A verse quoted word for word is
/// rarely longer.
const RECENT_WORDS: usize = 40;

/// Answers kept before the memory starts over.
const SEEN_MAX: usize = 1024;

/// A run of the words heard that fits one verse and no other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EarlyHit {
    pub verse: VerseKey,
    pub words: String,
}

/// Finds early quote cards. It remembers what each run of words matched, so
/// the search after the next word only asks about runs it hasn't seen.
#[derive(Debug, Default)]
pub struct EarlyQuotes {
    seen: HashMap<String, Vec<VerseKey>>,
}

impl EarlyQuotes {
    pub fn new() -> Self {
        Self::default()
    }

    /// The verses that a run of the latest words in `text` fits on its own,
    /// each with the longest such run. `lookup` gives the verses holding a
    /// phrase word for word, two at most, or `None` when the search failed.
    ///
    /// For each word it takes the longest run ending there that some verse
    /// holds. A run that fits no verse stays unfit with a word added in front,
    /// so the start only moves forward and each word costs about two lookups.
    /// A run with fewer than two significant words is never looked up: it is
    /// too common to tell anything, and costly to ask about.
    pub fn find(&mut self, text: &str, mut lookup: impl FnMut(&str) -> Option<Vec<VerseKey>>) -> Vec<EarlyHit> {
        if self.seen.len() > SEEN_MAX {
            self.seen.clear();
        }
        let all: Vec<&str> = text.split_whitespace().collect();
        let words = &all[all.len().saturating_sub(RECENT_WORDS)..];
        let mut hits: Vec<EarlyHit> = Vec::new();
        let mut start = 0;
        for end in 0..words.len() {
            // A run never spans the end of a sentence. Words either side of a
            // full stop can fit a verse neither sentence quotes.
            if end > 0 && ends_sentence(words[end - 1]) {
                start = end;
            }
            while start <= end {
                let run = words[start..=end].join(" ");
                let distinct = distinct_significant_word_count(&run);
                if distinct < 2 {
                    break;
                }
                let core = core(&words[start..=end]);
                let asked = core.to_lowercase();
                let verses = if let Some(verses) = self.seen.get(&asked) {
                    verses.clone()
                } else {
                    let Some(verses) = lookup(&core) else { return hits };
                    self.seen.insert(asked, verses.clone());
                    verses
                };
                if verses.is_empty() {
                    start += 1;
                    continue;
                }
                let longer = end - start + 1;
                if let ([verse], true) = (verses.as_slice(), says_enough(distinct, longer)) {
                    match hits.iter_mut().find(|h| h.verse == *verse) {
                        Some(h) if h.words.split_whitespace().count() < longer => h.words = run,
                        Some(_) => {}
                        None => hits.push(EarlyHit { verse: *verse, words: run }),
                    }
                }
                break;
            }
        }
        hits
    }
}

/// A run without the little words at its ends, as it is looked up. "To give
/// thanks unto the Lord" fits Psalm 92:1 alone, but only because of the "to":
/// the words a preacher means are in a dozen verses. A run must fit one verse
/// on the strength of its own words.
fn core(run: &[&str]) -> String {
    let plain = |w: &&str| distinct_significant_word_count(w) == 0;
    let first = run.iter().position(|w| !plain(w)).unwrap_or(run.len());
    let last = run.iter().rposition(|w| !plain(w)).map_or(first, |i| i + 1);
    run[first..last].join(" ")
}

/// The same sentence end the sentence buffer flushes on.
fn ends_sentence(word: &str) -> bool {
    word.ends_with(['.', '!', '?'])
}

/// Whether a run of `words` words with `distinct` different significant words
/// says enough to show the one verse it fits.
fn says_enough(distinct: usize, words: usize) -> bool {
    distinct >= EARLY_MIN_DISTINCT || (distinct >= LONG_RUN_DISTINCT && words >= EARLY_LONG_RUN)
}

/// An early hit as a detection for the merger, under the auto-queue line.
pub fn to_detection(hit: &EarlyHit, now_ms: u64) -> Detection {
    let (book, chapter, verse) = hit.verse;
    let book_name = BOOKS.iter().find(|b| b.number == book).map_or_else(String::new, |b| b.name.to_string());
    Detection {
        verse_ref: VerseRef { book_number: book, book_name, chapter, verse_start: verse, verse_end: None },
        verse_id: None,
        confidence: EARLY_CONFIDENCE,
        source: DetectionSource::QuoteMatch { score: EARLY_CONFIDENCE },
        transcript_snippet: hit.words.clone(),
        detected_at: now_ms,
        is_chapter_only: false,
        from_memory: false,
    }
}

/// Whether an early search is due, and when.
#[derive(Debug, PartialEq, Eq)]
pub enum Pace {
    Run,
    /// The words haven't changed since the last search.
    Same,
    /// Too few words to fit one verse yet.
    Short,
    /// Searched too recently. Ask again after this long.
    Wait(Duration),
}

/// Keeps early searches to a few a second, and only for new words.
#[derive(Debug, Default)]
pub struct EarlyPace {
    last: Option<(Instant, String)>,
}

impl EarlyPace {
    pub fn check(&self, text: &str, now: Instant) -> Pace {
        if distinct_significant_word_count(text) < LONG_RUN_DISTINCT {
            return Pace::Short;
        }
        match &self.last {
            Some((_, last)) if last == text => Pace::Same,
            Some((at, _)) if now.duration_since(*at) < EARLY_GAP => Pace::Wait(EARLY_GAP.saturating_sub(now.duration_since(*at))),
            _ => Pace::Run,
        }
    }

    pub fn ran(&mut self, text: &str, now: Instant) {
        self.last = Some((now, text.to_string()));
    }
}

/// The quote verses sent lately, by either search, so the same verse doesn't
/// show twice and a later early card never lowers a sure one.
#[derive(Debug, Default)]
pub struct SentQuotes {
    sent: Vec<(VerseKey, f64, Instant)>,
}

impl SentQuotes {
    /// Whether an early card for `verse` would be new.
    pub fn early_ok(&self, verse: VerseKey, now: Instant) -> bool {
        self.surest(verse, now).is_none()
    }

    /// Drops what the end-of-sentence search found that an early card already
    /// showed as sure or surer. A sure hit always goes through.
    pub fn drop_repeats(&self, merged: &mut Vec<MergedDetection>, now: Instant) {
        merged.retain(|m| {
            m.auto_queued
                || self.surest(verse_key(&m.detection.verse_ref), now).is_none_or(|sent| m.detection.confidence > sent)
        });
    }

    pub fn note(&mut self, verse: VerseKey, confidence: f64, now: Instant) {
        self.sent.retain(|(_, _, at)| now.duration_since(*at) < SENT_FOR);
        self.sent.push((verse, confidence, now));
    }

    /// The highest confidence `verse` was sent with lately.
    fn surest(&self, verse: VerseKey, now: Instant) -> Option<f64> {
        self.sent
            .iter()
            .filter(|(v, _, at)| *v == verse && now.duration_since(*at) < SENT_FOR)
            .map(|(_, c, _)| *c)
            .reduce(f64::max)
    }
}

/// The verse a reference starts at.
pub fn verse_key(r: &VerseRef) -> VerseKey {
    (r.book_number, r.chapter, r.verse_start)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny Bible: each verse's words, lowercased, for a word-for-word lookup.
    const VERSES: &[(VerseKey, &str)] = &[
        ((1, 1, 1), "in the beginning god created the heaven and the earth"),
        ((43, 1, 1), "in the beginning was the word and the word was with god and the word was god"),
        ((23, 43, 5), "fear not for i am with thee i will bring thy seed from the east"),
        ((1, 26, 24), "fear not for i am with thee and will bless thee"),
        ((23, 41, 10), "fear thou not for i am with thee be not dismayed for i am thy god"),
        ((59, 4, 8), "draw nigh to god and he will draw nigh to you cleanse your hands ye sinners"),
        ((40, 6, 33), "but seek ye first the kingdom of god and his righteousness"),
        ((43, 8, 2), "and early in the morning he came again into the temple and all the people came unto him and he sat down and taught them"),
        ((49, 4, 2), "with all lowliness and meekness with longsuffering forbearing one another in love"),
        ((19, 92, 1), "it is a good thing to give thanks unto the lord and to sing praises unto thy name o most high"),
        ((19, 107, 1), "o give thanks unto the lord for he is good for his mercy endureth for ever"),
        ((19, 46, 10), "be still and know that i am god i will be exalted among the heathen"),
    ];

    fn words(s: &str) -> String {
        s.split_whitespace()
            .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn lookup(asked: &mut Vec<String>) -> impl FnMut(&str) -> Option<Vec<VerseKey>> + '_ {
        |phrase: &str| {
            asked.push(phrase.to_string());
            let p = format!(" {} ", words(phrase));
            Some(VERSES.iter().filter(|(_, t)| format!(" {t} ").contains(&p)).map(|(k, _)| *k).take(2).collect())
        }
    }

    fn verses(hits: &[EarlyHit]) -> Vec<VerseKey> {
        hits.iter().map(|h| h.verse).collect()
    }

    #[test]
    fn a_quote_mid_sentence_shows_before_the_sentence_ends() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        let text = "so church seek ye first the kingdom of God and his";
        let hits = early.find(text, lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(40, 6, 33)]);
        assert_eq!(hits[0].words, "seek ye first the kingdom of God and his");
    }

    #[test]
    fn words_two_verses_share_wait_for_the_word_that_tells_them_apart() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        assert_eq!(early.find("he said fear not for I am with thee", lookup(&mut asked)), []);
        let hits = early.find("he said fear not for I am with thee and will bless", lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(1, 26, 24)]);
        // "In the beginning" is two verses, and one significant word.
        assert_eq!(early.find("in the beginning", lookup(&mut asked)), []);
        assert_eq!(early.find("in the beginning was the", lookup(&mut asked)), [], "one significant word");
        assert_eq!(early.find("in the beginning was the word and the word was with", lookup(&mut asked)), []);
        let hits = early.find("in the beginning was the word and the word was with God", lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(43, 1, 1)]);
    }

    #[test]
    fn a_short_run_needs_four_different_significant_words() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        // "draw", "nigh", "God": three, though only one verse holds them.
        assert_eq!(early.find("you must draw nigh to God", lookup(&mut asked)), []);
        let text = "you must draw nigh to God and he will draw nigh to you cleanse";
        assert_eq!(verses(&early.find(text, lookup(&mut asked))), vec![(59, 4, 8)]);
    }

    #[test]
    fn three_different_words_do_in_a_run_of_eight() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        assert_eq!(early.find("you must draw nigh to God and he will", lookup(&mut asked)), []);
        let hits = early.find("you must draw nigh to God and he will draw", lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(59, 4, 8)]);
        assert_eq!(hits[0].words, "draw nigh to God and he will draw");
    }

    #[test]
    fn a_few_words_of_plain_speech_one_verse_holds_show_nothing() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        // Only John 8:2 holds these words, but a preacher telling the story says them too.
        assert_eq!(early.find("then Jesus sat down and taught them on the hill", lookup(&mut asked)), []);
    }

    #[test]
    fn a_run_never_spans_the_end_of_a_sentence() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        // Colossians 3:12 ends and 3:13 starts. Ephesians 4:2 holds the words across the stop.
        let text = "kindness, humbleness of mind, meekness, longsuffering. Forbearing one another, and";
        assert_eq!(early.find(text, lookup(&mut asked)), []);
        assert!(asked.iter().all(|a| !a.contains("longsuffering. Forbearing")), "{asked:?}");
    }

    #[test]
    fn a_little_word_at_the_edge_never_makes_a_run_fit_one_verse() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        // "Give thanks unto the Lord" is in many verses. With "to" in front it
        // is in Psalm 92:1 alone, and with "for" after it in Psalm 107:1 alone,
        // but neither little word says which verse is meant.
        let text = "we are going to give thanks unto the Lord for all he has done";
        assert_eq!(early.find(text, lookup(&mut asked)), []);
        // A significant word that only one verse holds still settles it.
        let hits = early.find("it is a good thing to give thanks unto the Lord", lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(19, 92, 1)]);
    }

    #[test]
    fn the_little_words_at_the_edge_still_count_toward_a_long_run() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        // "Still", "know", "God": three, in a run of eight with the "be".
        let hits = early.find("so remember be still and know that I am God", lookup(&mut asked));
        assert_eq!(verses(&hits), vec![(19, 46, 10)]);
    }

    #[test]
    fn plain_speech_with_no_verse_in_it_shows_nothing() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        assert_eq!(early.find("the youth will meet on Saturday at four in the main hall", lookup(&mut asked)), []);
    }

    #[test]
    fn two_quotes_in_one_sentence_each_show() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        let text = "seek ye first the kingdom of God and then draw nigh to God and he will draw nigh";
        let mut got = verses(&early.find(text, lookup(&mut asked)));
        got.sort_unstable();
        assert_eq!(got, vec![(40, 6, 33), (59, 4, 8)]);
    }

    #[test]
    fn the_next_word_only_asks_about_new_runs() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        let text = "you see brother draw nigh to God and he will draw nigh";
        early.find(text, lookup(&mut asked));
        let first = asked.len();
        assert!(first <= 2 * text.split_whitespace().count(), "{asked:?}");
        asked.clear();
        early.find(&format!("{text} to"), lookup(&mut asked));
        assert!(asked.len() <= 2, "{asked:?}");
    }

    #[test]
    fn runs_of_common_words_are_never_asked_about() {
        let mut early = EarlyQuotes::new();
        let mut asked = vec![];
        early.find("and it is in the and of the to be", lookup(&mut asked));
        assert_eq!(asked, Vec::<String>::new());
    }

    #[test]
    fn a_failed_lookup_finds_nothing_and_is_asked_again() {
        let mut early = EarlyQuotes::new();
        let text = "draw nigh to God and he will draw nigh";
        assert_eq!(early.find(text, |_| None), []);
        let mut asked = vec![];
        assert_eq!(verses(&early.find(text, lookup(&mut asked))), vec![(59, 4, 8)]);
    }

    #[test]
    fn an_early_card_is_never_sure() {
        let hit = EarlyHit { verse: (59, 4, 8), words: "draw nigh to God and he will".into() };
        let d = to_detection(&hit, 7);
        assert_eq!(d.verse_ref.book_name, "James");
        assert_eq!((d.verse_ref.chapter, d.verse_ref.verse_start), (4, 8));
        assert!(d.confidence < crate::merger::AUTO_QUEUE_THRESHOLD);
        let merged = crate::DetectionMerger::new().merge(vec![], vec![d]);
        assert_eq!(merged.len(), 1);
        assert!(!merged[0].auto_queued);
    }

    #[test]
    fn early_searches_come_a_few_a_second_and_only_for_new_words() {
        let t0 = Instant::now();
        let mut pace = EarlyPace::default();
        assert_eq!(pace.check("draw nigh", t0), Pace::Short);
        assert_eq!(pace.check("draw nigh to God and he", t0), Pace::Run);
        pace.ran("draw nigh to God and he", t0);
        assert_eq!(pace.check("draw nigh to God and he", t0 + Duration::from_secs(2)), Pace::Same);
        let later = t0 + Duration::from_millis(100);
        assert_eq!(pace.check("draw nigh to God and he will", later), Pace::Wait(Duration::from_millis(300)));
        assert_eq!(pace.check("draw nigh to God and he will", t0 + EARLY_GAP), Pace::Run);
    }

    fn merged(verse: VerseKey, confidence: f64, auto_queued: bool) -> MergedDetection {
        let hit = EarlyHit { verse, words: String::new() };
        let mut detection = to_detection(&hit, 0);
        detection.confidence = confidence;
        MergedDetection { detection, auto_queued }
    }

    #[test]
    fn one_verse_shows_once_and_can_still_turn_sure() {
        let t0 = Instant::now();
        let mut sent = SentQuotes::default();
        assert!(sent.early_ok((59, 4, 8), t0));
        sent.note((59, 4, 8), EARLY_CONFIDENCE, t0);
        assert!(!sent.early_ok((59, 4, 8), t0 + Duration::from_secs(5)), "an early card shows once");
        // The sentence's own search finds it again: a suggestion no surer is a repeat,
        // a surer one or a sure one goes through, and so does another verse.
        let mut found = vec![
            merged((59, 4, 8), 0.72, false),
            merged((40, 6, 33), 0.72, false),
        ];
        sent.drop_repeats(&mut found, t0 + Duration::from_secs(6));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].detection.verse_ref.book_name, "Matthew");
        let mut found = vec![merged((59, 4, 8), 0.82, true)];
        sent.drop_repeats(&mut found, t0 + Duration::from_secs(6));
        assert_eq!(found.len(), 1, "a sure hit always goes through");
        // Once the sentence's search made it sure, no early card follows to lower it.
        sent.note((59, 4, 8), 0.82, t0 + Duration::from_secs(6));
        assert!(!sent.early_ok((59, 4, 8), t0 + Duration::from_secs(20)));
        // Long after, the verse is new again.
        assert!(sent.early_ok((59, 4, 8), t0 + Duration::from_secs(6) + SENT_FOR));
    }
}
