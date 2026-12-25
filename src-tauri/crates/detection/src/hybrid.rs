//! Combines FTS5 results and vector detections for the live semantic path.
//! The caller resolves verse refs first, so this module never touches the
//! database. Confidence is set like this:
//!
//! - Phrase tier gets 0.82 for a long quote and 0.72 for a short one.
//! - AND tier maps BM25 rank onto 0.50 to 0.70 with min-max scaling. From
//!   fewer than 4 different significant words it gets 0.40 and only backs a
//!   vector hit.
//! - Vector hits keep their cosine similarity, weighed by [`weigh_vector_hit`]:
//!   less 0.15 when the verse shares none of the sentence's telling words,
//!   less 0.14 when it barely rises over the crowd of loosely related verses
//!   and shares no more than half its words, and sure when it is close, far
//!   ahead of the next verse and shares most words. The best hit skips the
//!   cuts when it stands clear of both the crowd and the second hit. In a
//!   prayer only that standout hit is kept.
//! - A verse found by both takes the higher score plus 0.08, capped at 0.95.
//!   A short phrase quote the vector search also puts clearly first is sure.
//! - Hits more than 0.04 behind the best are dropped, so one quote gives its
//!   verse and close parallels, not every loosely related verse. During a
//!   sermon the app lists only the best.
//! - Only the best candidate can reach the 0.80 auto-queue line.

use hark_bible::{distinct_significant_word_count, significant_word_count, FtsTier, TieredBm25Result};

pub use crate::merger::{AGREEMENT_BOOST, BOOST_CAP};
use crate::merger::{rank, AUTO_QUEUE_THRESHOLD};
use crate::quote::{calls_on_god, word_agreement, word_order_agreement};
use crate::semantic::detector::{VectorHits, DEFAULT_CONFIDENCE_THRESHOLD as VECTOR_FLOOR};
use crate::types::{Detection, DetectionSource, VerseRef};

/// Confidence for a phrase-tier hit with at least [`QUOTE_LONG_MIN_WORDS`]
/// significant words. Reciting that much of a verse is as strong as saying
/// the reference, so this clears the 0.80 auto-queue line.
pub const QUOTE_LONG_CONFIDENCE: f64 = 0.82;

/// Confidence for a shorter phrase-tier hit. It only shows as a suggestion.
pub const QUOTE_SHORT_CONFIDENCE: f64 = 0.72;

/// Significant-word threshold separating long from short quotes.
pub const QUOTE_LONG_MIN_WORDS: usize = 6;

/// AND-tier confidences are min-max normalized into this band.
pub const AND_MIN_CONFIDENCE: f64 = 0.50;
pub const AND_MAX_CONFIDENCE: f64 = 0.70;

/// A lone AND-tier result has nothing to scale against, so it gets the
/// middle of the band.
pub const AND_SINGLE_CONFIDENCE: f64 = 0.60;

/// Fewest different significant words for an AND-tier hit to stand alone.
/// With fewer, as in "God is good all the time", most verses holding those
/// words are a coincidence, so the hit only backs a vector match.
pub const AND_MIN_DISTINCT_WORDS: usize = 4;

/// Confidence of an AND-tier hit from too few words. It is under the 0.45
/// suggestion floor, so it shows only when the vector search agrees.
pub const AND_SUPPORT_CONFIDENCE: f64 = 0.40;

/// Smallest AND-tier rank spread worth scaling over.
///
/// `f64::EPSILON` is too small. BM25 ranks for near-identical verses can
/// differ by about 1e-10 of rounding error, and dividing by that turns noise
/// into a wide confidence spread. 1e-9 absorbs the rounding and is still far
/// below any real difference in relevance.
const AND_SPREAD_EPSILON: f64 = 1e-9;

/// How far a vector hit drops when the verse shares none of the sentence's
/// telling words. A quote or paraphrase nearly always keeps one of its verse's
/// words, while a prayer or announcement that only sounds scriptural often
/// keeps none. 0.15 takes those under the 0.45 suggestion floor unless the
/// meaning match is strong.
pub const NO_SHARED_WORDS_PENALTY: f64 = 0.15;

/// How far over the crowd level ([`VectorHits::crowd`]) a hit must be to count
/// as picked out of it. A quote, even a loose one, usually clears it. A prayer
/// or announcement that only sounds scriptural sits among many verses at
/// about the same distance.
pub const CROWD_LEAD: f64 = 0.08;

/// How far a hit drops when it is less than [`CROWD_LEAD`] over the crowd and
/// shares no more than half of the sentence's telling words. Most such hits
/// are coincidences, and 0.14 takes them under the 0.45 suggestion floor
/// unless the meaning match is strong. Half is not enough there: it is one
/// word of two or two of four, as "holy spirit" or "give" and "offering",
/// which any verse on the subject shares.
pub const IN_THE_CROWD_PENALTY: f64 = 0.14;

/// How far the best hit must lead the second for it to stand out. A verse
/// that stands out from the crowd and the second hit skips both cuts, since a
/// quote in modern words often shares no word with the King James text. It is
/// also how close a hit must stay to the best to be shown beside it.
pub const STANDOUT_MARGIN: f64 = 0.04;

/// Share of the sentence's telling words a verse must use to agree with it.
pub const WORDS_AGREE: f64 = 0.5;

/// A best hit at least this close in meaning, at least [`SURE_MARGIN`] ahead
/// of the second and agreeing in words is sure on its own.
pub const SURE_SIMILARITY: f64 = 0.68;
pub const SURE_MARGIN: f64 = 0.10;

/// Furthest the vector search's own best may sit behind a word match and still
/// be shown beside it. Further back, the words have settled it, as an exact
/// KJV quote at 0.82 against a loosely similar verse at 0.53.
pub const VECTOR_BEST_BEHIND: f64 = 0.10;

/// A phrase-tier quote is sure when the vector search puts the same verse
/// first by at least this much, even when the quote is short.
pub const PHRASE_SURE_MARGIN: f64 = 0.05;

/// How one sentence's vector hits sit against each other. Read it from the
/// search before weighing the hits one by one.
#[derive(Debug, Clone, Copy)]
pub struct VectorField {
    best: f64,
    /// The second hit, or the similarity floor when there is none.
    second: f64,
    crowd: Option<f64>,
}

impl VectorField {
    pub fn of(hits: &VectorHits) -> Self {
        Self::new(&hits.detections, hits.crowd)
    }

    fn new(detections: &[Detection], crowd: Option<f64>) -> Self {
        let mut sims: Vec<f64> = detections.iter().filter_map(similarity).collect();
        sims.sort_by(|a, b| b.total_cmp(a));
        Self {
            best: sims.first().copied().unwrap_or(0.0),
            second: sims.get(1).copied().unwrap_or(VECTOR_FLOOR),
            crowd,
        }
    }

    fn margin(&self) -> f64 {
        self.best - self.second
    }
}

fn similarity(detection: &Detection) -> Option<f64> {
    match detection.source {
        DetectionSource::Semantic { similarity } => Some(similarity),
        _ => None,
    }
}

/// Weighs a resolved vector hit by the words its verse shares with what was
/// said and by how it sits in `field`. A sentence with no telling words at all
/// counts as sharing none for the crowd cut but keeps its score otherwise.
///
/// A sentence that calls on God, as "Father, we lift up the sick", is a prayer
/// in the speaker's own words. The vector search finds verses that pray alike,
/// so a hit counts only when it stands out. A prayed verse is still found by
/// its words in the FTS tiers.
pub fn weigh_vector_hit(detection: &mut Detection, said: &str, verse_text: &str, field: &VectorField) {
    let Some(sim) = similarity(detection) else { return };
    let agreement = word_agreement(said, verse_text);
    let Some(crowd) = field.crowd else {
        // Too few verses were ranked to show a crowd, so only the word check runs.
        if agreement == Some(0.0) {
            detection.confidence -= NO_SHARED_WORDS_PENALTY;
        }
        return;
    };
    let best = sim >= field.best;
    let lead = sim - crowd;
    if !(best && lead >= CROWD_LEAD && field.margin() >= STANDOUT_MARGIN) {
        if calls_on_god(said) {
            detection.confidence = 0.0;
            return;
        }
        if agreement == Some(0.0) {
            detection.confidence -= NO_SHARED_WORDS_PENALTY;
        }
        if lead < CROWD_LEAD && agreement.is_none_or(|a| a <= WORDS_AGREE) {
            detection.confidence -= IN_THE_CROWD_PENALTY;
        }
    }
    if best && sim >= SURE_SIMILARITY && field.margin() >= SURE_MARGIN && agreement.is_some_and(|a| a >= WORDS_AGREE) {
        detection.confidence = detection.confidence.max(AUTO_QUEUE_THRESHOLD);
    }
}

/// Combines FTS5 results with vector detections.
///
/// The caller must resolve `verse_ref` on each vector detection. Entries with
/// `book_number == 0` are skipped because they can't be deduplicated or shown.
/// Output is sorted by confidence, highest first. The caller then passes it
/// to the app's shared `DetectionMerger`.
pub fn combine_semantic(
    query: &str,
    fts: &[TieredBm25Result],
    vector: Vec<Detection>,
    now_ms: u64,
) -> Vec<Detection> {
    // BM25 ranks are negative, and more negative means more relevant. Scale
    // over this query's AND results only.
    let (best, worst) = fts
        .iter()
        .filter(|r| r.tier == FtsTier::And)
        .map(|r| r.rank)
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(best, worst), rank| (best.min(rank), worst.max(rank)));
    let and_spread = worst - best;

    let quote_confidence = if significant_word_count(query) >= QUOTE_LONG_MIN_WORDS {
        QUOTE_LONG_CONFIDENCE
    } else {
        QUOTE_SHORT_CONFIDENCE
    };

    let and_stands_alone = distinct_significant_word_count(query) >= AND_MIN_DISTINCT_WORDS;

    let vector: Vec<Detection> = vector.into_iter().filter(|d| d.verse_ref.book_number > 0).collect();
    let field = VectorField::new(&vector, None);
    let best_vector = vector
        .iter()
        .find(|d| similarity(d).is_some_and(|s| s >= field.best))
        .map(|d| same_verse_key(&d.verse_ref));
    let phrase_backed = best_vector.is_some_and(|key| {
        field.margin() >= PHRASE_SURE_MARGIN
            && fts.iter().any(|r| r.tier == FtsTier::Phrase && (r.book_number, r.chapter, r.verse) == key)
    });

    let mut out: Vec<Detection> = Vec::with_capacity(fts.len() + vector.len());
    for r in fts {
        let confidence = match r.tier {
            FtsTier::Phrase => quote_confidence,
            FtsTier::And if !and_stands_alone => AND_SUPPORT_CONFIDENCE,
            FtsTier::And => {
                if and_spread < AND_SPREAD_EPSILON {
                    AND_SINGLE_CONFIDENCE
                } else {
                    AND_MIN_CONFIDENCE
                        + (AND_MAX_CONFIDENCE - AND_MIN_CONFIDENCE)
                            * ((worst - r.rank) / and_spread)
                }
            }
        };
        out.push(Detection {
            verse_ref: VerseRef {
                book_number: r.book_number,
                book_name: r.book_name.clone(),
                chapter: r.chapter,
                verse_start: r.verse,
                verse_end: None,
            },
            verse_id: None,
            confidence,
            source: DetectionSource::QuoteMatch { score: confidence },
            transcript_snippet: query.to_string(),
            detected_at: now_ms,
            is_chapter_only: false,
            from_memory: false,
        });
    }

    out.extend(vector);
    rank(&mut out);
    // Keep the best and what it doesn't stand out from, as parallels. The
    // vector search's own best stays too when the words picked another verse
    // just ahead of it.
    if let Some(top) = out.first().map(|d| d.confidence) {
        out.retain(|d| {
            top - d.confidence <= STANDOUT_MARGIN
                || (top - d.confidence <= VECTOR_BEST_BEHIND && similarity(d).is_some_and(|s| field.best - s <= STANDOUT_MARGIN))
        });
    }
    // A short quote the vector search also clearly puts first is sure.
    if let Some(top) = out.first_mut() {
        if phrase_backed && best_vector == Some(same_verse_key(&top.verse_ref)) {
            top.confidence = top.confidence.max(AUTO_QUEUE_THRESHOLD);
        }
    }
    // One sentence quotes one verse, so only the best match can be sure. The
    // rest stay suggestions, as "the beginning of knowledge" next to "the
    // beginning of wisdom".
    for d in out.iter_mut().skip(1) {
        d.confidence = d.confidence.min(AUTO_QUEUE_THRESHOLD - 0.01);
    }
    out
}

/// Least a quote cut from after a lead-in needs to replace the whole
/// sentence's matches. Most such quotes are everyday words ("take care of your
/// mother") that loosely meet some verse at 0.50 to 0.58, so only a clear
/// match counts.
pub const LEAD_IN_QUOTE_MIN: f64 = 0.60;

/// Whether to search the quote after a lead-in as well. A sentence whose
/// words already found a sure verse is not searched twice.
pub fn search_after_lead_in(whole: &[Detection]) -> bool {
    whole.first().is_none_or(|d| d.confidence < AUTO_QUEUE_THRESHOLD)
}

/// Of the matches for a whole sentence and for the quote after its lead-in
/// (see [`crate::quote::after_lead_in`]), the set whose best is stronger. The
/// quote's set must reach [`LEAD_IN_QUOTE_MIN`]. A tie keeps the whole
/// sentence.
pub fn keep_better(whole: Vec<Detection>, quote: Vec<Detection>) -> Vec<Detection> {
    let top = |d: &[Detection]| d.first().map_or(0.0, |d| d.confidence);
    if top(&quote) >= LEAD_IN_QUOTE_MIN && top(&quote) > top(&whole) {
        quote
    } else {
        whole
    }
}

/// How close behind the top a match must be to count as a near tie.
pub const NEAR_TIE: f64 = 0.06;

/// How much more of the sentence, in order, a near-tie match must have to
/// pass the top. 0.2 is two words of a ten-word quote.
pub const ORDER_LEAD: f64 = 0.2;

/// Settles a near tie between two verses by the words each has in the order
/// they were said, as Psalm 56:3 against 56:11, which share their telling
/// words. `verse_text` gives the KJV text of a match. A tie it
/// settles is close by nature, so neither match is sure afterwards.
pub fn settle_near_tie(out: &mut [Detection], said: &str, verse_text: impl Fn(&VerseRef) -> Option<String>) {
    let Some(top) = out.first().map(|d| d.confidence) else { return };
    let order = |d: &Detection| verse_text(&d.verse_ref).map_or(0.0, |t| word_order_agreement(said, &t));
    let near: Vec<usize> = (1..out.len()).filter(|&i| top - out[i].confidence <= NEAR_TIE).collect();
    if near.is_empty() {
        return;
    }
    let top_order = order(&out[0]);
    let Some((i, best)) = near.into_iter().map(|i| (i, order(&out[i]))).max_by(|a, b| a.1.total_cmp(&b.1)) else {
        return;
    };
    // The small slack lets six words of ten pass four of ten exactly.
    if best + 1e-9 < top_order + ORDER_LEAD {
        return;
    }
    let cap = AUTO_QUEUE_THRESHOLD - 0.01;
    let (high, low) = (top.min(cap), out[i].confidence.min(cap));
    out[0].confidence = low;
    out[i].confidence = high;
    out.swap(0, i);
}

fn same_verse_key(v: &VerseRef) -> (i32, i32, i32) {
    (v.book_number, v.chapter, v.verse_start)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fts(tier: FtsTier, rank: f64, book: i32, chapter: i32, verse: i32) -> TieredBm25Result {
        TieredBm25Result {
            tier,
            rank,
            book_number: book,
            book_name: format!("Book{book}"),
            chapter,
            verse,
        }
    }

    fn vector_detection(book: i32, chapter: i32, verse: i32, similarity: f64) -> Detection {
        Detection {
            verse_ref: VerseRef {
                book_number: book,
                book_name: format!("Book{book}"),
                chapter,
                verse_start: verse,
                verse_end: None,
            },
            verse_id: Some(i64::from(book) * 1_000_000 + i64::from(chapter) * 1000 + i64::from(verse)),
            confidence: similarity,
            source: DetectionSource::Semantic { similarity },
            transcript_snippet: String::new(),
            detected_at: 0,
            is_chapter_only: false,
            from_memory: false,
        }
    }

    const LONG_QUOTE: &str =
        "be doers of the word and not hearers only deceiving your own selves";
    const SHORT_QUOTE: &str = "the Lord is my shepherd";

    #[test]
    fn phrase_long_quote_gets_082() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::Phrase, -8.0, 59, 1, 22)],
            vec![],
            1,
        );
        assert_eq!(out.len(), 1);
        assert!((out[0].confidence - QUOTE_LONG_CONFIDENCE).abs() < f64::EPSILON);
        assert!(matches!(out[0].source, DetectionSource::QuoteMatch { .. }));
    }

    #[test]
    fn phrase_short_quote_gets_072() {
        let out = combine_semantic(
            SHORT_QUOTE,
            &[fts(FtsTier::Phrase, -5.0, 19, 23, 1)],
            vec![],
            1,
        );
        assert_eq!(out.len(), 1);
        assert!((out[0].confidence - QUOTE_SHORT_CONFIDENCE).abs() < f64::EPSILON);
    }

    #[test]
    fn and_tier_min_max_normalizes_into_band() {
        // The best rank (-5.0) maps to 0.70, -4.6 to 0.68 and the worst (-1.0)
        // to 0.50, which is too far behind to show.
        let out = combine_semantic(
            LONG_QUOTE,
            &[
                fts(FtsTier::And, -5.0, 59, 1, 22),
                fts(FtsTier::And, -4.6, 45, 8, 28),
                fts(FtsTier::And, -1.0, 43, 3, 16),
            ],
            vec![],
            1,
        );
        assert_eq!(out.len(), 2);
        let best = out.iter().find(|d| d.verse_ref.book_number == 59).unwrap();
        let next = out.iter().find(|d| d.verse_ref.book_number == 45).unwrap();
        assert!((best.confidence - AND_MAX_CONFIDENCE).abs() < 1e-9);
        assert!((next.confidence - 0.68).abs() < 1e-9);
        assert!(matches!(best.source, DetectionSource::QuoteMatch { .. }));
    }

    #[test]
    fn single_and_result_gets_060() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::And, -3.0, 59, 1, 22)],
            vec![],
            1,
        );
        assert_eq!(out.len(), 1);
        assert!((out[0].confidence - AND_SINGLE_CONFIDENCE).abs() < f64::EPSILON);
    }

    #[test]
    fn equal_and_ranks_get_060() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[
                fts(FtsTier::And, -3.0, 59, 1, 22),
                fts(FtsTier::And, -3.0, 43, 3, 16),
            ],
            vec![],
            1,
        );
        for d in &out {
            assert!((d.confidence - AND_SINGLE_CONFIDENCE).abs() < f64::EPSILON);
        }
    }

    #[test]
    fn near_equal_and_ranks_collapse_to_060() {
        // Ranks that differ only by rounding error get the middle band
        // instead of a scaled spread.
        let out = combine_semantic(
            LONG_QUOTE,
            &[
                fts(FtsTier::And, -3.0, 59, 1, 22),
                fts(FtsTier::And, -3.000_000_000_1, 43, 3, 16),
            ],
            vec![],
            1,
        );
        for d in &out {
            assert!((d.confidence - AND_SINGLE_CONFIDENCE).abs() < f64::EPSILON);
        }
    }

    #[test]
    fn agreement_boosts_and_caps() {
        // Phrase 0.82 and vector 0.75 on one verse give a single 0.90 entry.
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::Phrase, -8.0, 59, 1, 22)],
            vec![vector_detection(59, 1, 22, 0.75)],
            1,
        );
        assert_eq!(out.len(), 1, "agreement must dedup to one entry");
        assert!((out[0].confidence - 0.90).abs() < 1e-9);
        assert!(
            matches!(out[0].source, DetectionSource::QuoteMatch { .. }),
            "FTS label survives the merge"
        );
        assert!(out[0].verse_id.is_some(), "verse_id carried for resolution");

        // AND 0.60 and vector 0.90 would give 0.98, which caps at 0.95.
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::And, -3.0, 59, 1, 22)],
            vec![vector_detection(59, 1, 22, 0.90)],
            1,
        );
        assert!((out[0].confidence - BOOST_CAP).abs() < 1e-9);
    }

    #[test]
    fn a_vector_hit_weighed_below_the_floor_is_no_agreement() {
        // A prayer zeroes the vector hit, so the words alone set the score.
        for weighed in [0.0, 0.40] {
            let out = combine_semantic(
                LONG_QUOTE,
                &[fts(FtsTier::Phrase, -8.0, 59, 1, 22)],
                vec![vector_detection(59, 1, 22, weighed)],
                1,
            );
            assert!((out[0].confidence - QUOTE_LONG_CONFIDENCE).abs() < 1e-9, "{weighed}");
        }
    }

    #[test]
    fn vector_only_passes_through_raw_cosine() {
        let out = combine_semantic(LONG_QUOTE, &[], vec![vector_detection(43, 3, 16, 0.63)], 1);
        assert_eq!(out.len(), 1);
        assert!((out[0].confidence - 0.63).abs() < f64::EPSILON);
        assert!(matches!(out[0].source, DetectionSource::Semantic { .. }));
    }

    #[test]
    fn multiple_vector_hits_only_boost_one_quote_once() {
        let fts_results = [fts(FtsTier::Phrase, -2.0, 43, 3, 16)];
        let vector = vec![vector_detection(43, 3, 16, 0.65), vector_detection(43, 3, 16, 0.80)];
        let out = combine_semantic("for God so loved the world", &fts_results, vector, 0);
        assert_eq!(out.len(), 1);
        assert!((out[0].confidence - 0.88).abs() < 1e-9);
    }

    #[test]
    fn a_vector_hit_sharing_no_words_ranks_below_one_that_does() {
        // "never leave you nor forsake you": the wrong verse scores higher
        // on meaning but shares no telling word.
        let said = "he will never leave you nor forsake you.";
        let mut wrong = vector_detection(5, 15, 16, 0.63);
        let mut right = vector_detection(58, 13, 5, 0.61);
        let field = VectorField::new(&[wrong.clone(), right.clone()], None);
        weigh_vector_hit(&mut wrong, said, "And it shall be, if he say unto thee, I will not go away from thee;", &field);
        weigh_vector_hit(&mut right, said, "for he hath said, I will never leave thee, nor forsake thee.", &field);
        assert!((wrong.confidence - (0.63 - NO_SHARED_WORDS_PENALTY)).abs() < 1e-9);
        assert!((right.confidence - 0.61).abs() < 1e-9);

        let out = combine_semantic(said, &[], vec![wrong, right], 1);
        assert_eq!(out[0].verse_ref.book_number, 58);
    }

    #[test]
    fn an_and_hit_from_few_words_only_backs_a_vector_match() {
        let said = "God is good all the time, and all the time God is good.";
        let out = combine_semantic(said, &[fts(FtsTier::And, -15.0, 9, 20, 12)], vec![], 1);
        assert!((out[0].confidence - AND_SUPPORT_CONFIDENCE).abs() < 1e-9);
        assert!(out[0].confidence < 0.45);

        let out = combine_semantic(
            said,
            &[fts(FtsTier::And, -15.0, 9, 20, 12)],
            vec![vector_detection(9, 20, 12, 0.60)],
            1,
        );
        assert!((out[0].confidence - 0.68).abs() < 1e-9, "agreement still boosts");
    }

    #[test]
    fn only_the_best_candidate_reaches_the_auto_queue_line() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::Phrase, -8.0, 20, 9, 10), fts(FtsTier::Phrase, -7.0, 19, 111, 10)],
            vec![vector_detection(20, 9, 10, 0.80), vector_detection(19, 111, 10, 0.78)],
            1,
        );
        assert!(out[0].confidence >= AUTO_QUEUE_THRESHOLD);
        assert!(out[1].confidence < AUTO_QUEUE_THRESHOLD);
        assert!(out[1].confidence > 0.70, "it stays a strong suggestion");
    }

    #[test]
    fn a_sentence_without_telling_words_keeps_its_vector_score() {
        let mut d = vector_detection(62, 4, 8, 0.70);
        let field = VectorField::new(&[d.clone()], Some(0.55));
        weigh_vector_hit(&mut d, "God is good.", "He that loveth not knoweth not God; for God is love.", &field);
        assert!((d.confidence - 0.70).abs() < 1e-9);
    }

    const DO_NOT_FEAR: &str = "Fear thou not; for I am with thee: be not dismayed; for I am thy God: \
        I will strengthen thee; yea, I will help thee; yea, I will uphold thee with the right hand of my righteousness.";

    #[test]
    fn a_best_hit_clear_of_the_crowd_keeps_its_score_without_shared_words() {
        // Said in modern words, the verse shares none of them.
        let said = "Don't be afraid, I'm beside you, don't be discouraged, I'm your God.";
        let mut d = vector_detection(23, 41, 10, 0.67);
        let field = VectorField::new(&[d.clone(), vector_detection(24, 1, 8, 0.62)], Some(0.58));
        weigh_vector_hit(&mut d, said, DO_NOT_FEAR, &field);
        assert!((d.confidence - 0.67).abs() < 1e-9);

        // With a close second it no longer stands out, so the word check holds.
        let mut d = vector_detection(23, 41, 10, 0.67);
        let field = VectorField::new(&[d.clone(), vector_detection(24, 1, 8, 0.65)], Some(0.58));
        weigh_vector_hit(&mut d, said, DO_NOT_FEAR, &field);
        assert!((d.confidence - (0.67 - NO_SHARED_WORDS_PENALTY)).abs() < 1e-9);
    }

    #[test]
    fn a_hit_lost_in_the_crowd_with_few_shared_words_drops_under_the_floor() {
        let said = "Make sure you sign up for the picnic at the welcome desk after service.";
        let verse = "Let all things be done decently and in order.";
        let mut d = vector_detection(46, 14, 40, 0.57);
        let field = VectorField::new(&[d.clone(), vector_detection(19, 122, 1, 0.56)], Some(0.52));
        weigh_vector_hit(&mut d, said, verse, &field);
        assert!(d.confidence < 0.45, "{}", d.confidence);

        // The same distance from the crowd is fine when most words agree.
        let said = "Let everything be done in order and decently.";
        let mut d = vector_detection(46, 14, 40, 0.57);
        weigh_vector_hit(&mut d, said, verse, &field);
        assert!((d.confidence - 0.57).abs() < 1e-9);
    }

    #[test]
    fn a_close_clear_vector_hit_that_agrees_in_words_is_sure() {
        let said = "Seek first the kingdom of God and his righteousness, and all these things will be given to you.";
        let verse = "But seek ye first the kingdom of God, and his righteousness; and all these things shall be added unto you.";
        let weighed = |second: f64, crowd: Option<f64>| {
            let mut d = vector_detection(40, 6, 33, 0.74);
            let field = VectorField::new(&[d.clone(), vector_detection(42, 12, 31, second)], crowd);
            weigh_vector_hit(&mut d, said, verse, &field);
            d.confidence
        };
        assert!(weighed(0.60, Some(0.55)) >= AUTO_QUEUE_THRESHOLD);

        // Not when the second is close behind, nor when the search reports no crowd.
        assert!(weighed(0.70, Some(0.55)) < AUTO_QUEUE_THRESHOLD);
        assert!(weighed(0.60, None) < AUTO_QUEUE_THRESHOLD);
    }

    #[test]
    fn a_hit_in_the_crowd_needs_more_than_half_its_words() {
        // "holy spirit" is half of four telling words, which any verse on the
        // Spirit shares.
        let said = "The Holy Spirit moves in this service.";
        let verse = "Cast me not away from thy presence; and take not thy holy spirit from me.";
        let mut d = vector_detection(19, 51, 11, 0.56);
        let field = VectorField::new(&[d.clone(), vector_detection(44, 2, 4, 0.55)], Some(0.50));
        weigh_vector_hit(&mut d, said, verse, &field);
        assert!(d.confidence < 0.45, "{}", d.confidence);

        // Three of four is enough.
        let said = "Do not take your holy spirit away.";
        let mut d = vector_detection(19, 51, 11, 0.56);
        weigh_vector_hit(&mut d, said, verse, &field);
        assert!((d.confidence - 0.56).abs() < 1e-9);
    }

    #[test]
    fn a_prayer_only_keeps_a_vector_hit_that_stands_out() {
        let said = "Lord, heal every broken heart in this room.";
        let verse = "He healeth the broken in heart, and bindeth up their wounds.";
        let weighed = |second: f64| {
            let mut d = vector_detection(19, 147, 3, 0.61);
            let field = VectorField::new(&[d.clone(), vector_detection(23, 61, 1, second)], Some(0.52));
            weigh_vector_hit(&mut d, said, verse, &field);
            d.confidence
        };
        assert!(weighed(0.60) < 0.45, "a prayer among close verses");
        assert!((weighed(0.55) - 0.61).abs() < 1e-9, "a prayer that picks one verse out");

        // The same words said as a statement keep the usual weighing.
        let mut d = vector_detection(19, 147, 3, 0.61);
        let field = VectorField::new(&[d.clone(), vector_detection(23, 61, 1, 0.60)], Some(0.53));
        weigh_vector_hit(&mut d, "The Lord heals every broken heart.", verse, &field);
        assert!((d.confidence - 0.61).abs() < 1e-9);
    }

    #[test]
    fn hits_far_behind_the_leader_are_dropped() {
        let said = "Love your neighbour as yourself.";
        let out = combine_semantic(
            said,
            &[],
            vec![
                vector_detection(40, 22, 39, 0.65),
                vector_detection(45, 13, 10, 0.62),
                vector_detection(48, 5, 14, 0.615),
                vector_detection(41, 12, 33, 0.59),
            ],
            1,
        );
        let verses: Vec<i32> = out.iter().map(|d| d.verse_ref.book_number).collect();
        assert_eq!(verses, [40, 45, 48]);
    }

    #[test]
    fn the_vector_best_stays_beside_a_word_match_that_passes_it() {
        // The AND tier and the vector search pick different verses of a psalm.
        let said = "When I am afraid, I put my trust in you.";
        let out = combine_semantic(
            said,
            &[fts(FtsTier::And, -9.0, 19, 56, 11)],
            vec![
                vector_detection(19, 56, 3, 0.71),
                vector_detection(19, 56, 11, 0.67),
                vector_detection(20, 29, 25, 0.52),
            ],
            1,
        );
        let verses: Vec<i32> = out.iter().map(|d| d.verse_ref.verse_start).collect();
        assert_eq!(verses, [11, 3]);
    }

    #[test]
    fn a_near_tie_goes_to_the_verse_with_the_words_in_order() {
        let said = "When I am afraid, I will put my trust in you.";
        let text = |r: &VerseRef| {
            Some(match r.verse_start {
                3 => "What time I am afraid, I will trust in thee.".to_string(),
                11 => "In God have I put my trust: I will not be afraid what man can do unto me.".to_string(),
                _ => return None,
            })
        };
        let mut out = combine_semantic(
            said,
            &[fts(FtsTier::And, -9.0, 19, 56, 11)],
            vec![vector_detection(19, 56, 3, 0.71), vector_detection(19, 56, 11, 0.67)],
            1,
        );
        settle_near_tie(&mut out, said, text);
        let verses: Vec<i32> = out.iter().map(|d| d.verse_ref.verse_start).collect();
        assert_eq!(verses, [3, 11]);
        assert!(out[0].confidence > out[1].confidence);
        assert!(out[0].confidence < AUTO_QUEUE_THRESHOLD);

        // Far apart, the order of the words doesn't matter.
        let mut out = vec![vector_detection(19, 56, 11, 0.9), vector_detection(19, 56, 3, 0.6)];
        out[0].confidence = 0.80;
        out[1].confidence = 0.60;
        settle_near_tie(&mut out, said, text);
        assert_eq!(out[0].verse_ref.verse_start, 11);

        // Six words of ten in order against four is exactly the lead.
        let said = "one two three four five six seven eight nine ten";
        let text = |r: &VerseRef| {
            Some(match r.verse_start {
                1 => "one two three four".to_string(),
                2 => "one two three four five six".to_string(),
                _ => return None,
            })
        };
        let mut out = vec![vector_detection(19, 1, 1, 0.7), vector_detection(19, 1, 2, 0.7)];
        out[0].confidence = 0.70;
        out[1].confidence = 0.68;
        settle_near_tie(&mut out, said, text);
        assert_eq!(out[0].verse_ref.verse_start, 2);
    }

    #[test]
    fn the_vector_best_goes_when_a_word_match_is_far_ahead() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[fts(FtsTier::Phrase, -9.0, 18, 1, 21)],
            vec![vector_detection(23, 52, 5, 0.53), vector_detection(18, 1, 21, 0.50)],
            1,
        );
        let verses: Vec<(i32, i32)> = out.iter().map(|d| (d.verse_ref.book_number, d.verse_ref.chapter)).collect();
        assert_eq!(verses, [(18, 1)]);
    }

    #[test]
    fn the_quote_after_a_lead_in_wins_only_when_it_clearly_matches() {
        let at = |c: f64| {
            let mut d = vector_detection(18, 1, 21, 0.6);
            d.confidence = c;
            vec![d]
        };
        assert_eq!(keep_better(vec![], at(0.82))[0].confidence, 0.82);
        assert_eq!(keep_better(at(0.50), at(0.70))[0].confidence, 0.70);
        assert_eq!(keep_better(vec![], at(0.55)), Vec::<Detection>::new());
        assert_eq!(keep_better(at(0.72), at(0.70))[0].confidence, 0.72);
    }

    #[test]
    fn a_short_phrase_quote_the_vector_search_puts_clearly_first_is_sure() {
        let phrase = [fts(FtsTier::Phrase, -5.0, 16, 8, 10)];
        let out = combine_semantic(
            SHORT_QUOTE,
            &phrase,
            vec![vector_detection(16, 8, 10, 0.70), vector_detection(19, 21, 1, 0.63)],
            1,
        );
        assert!(out[0].confidence >= AUTO_QUEUE_THRESHOLD);

        let out = combine_semantic(
            SHORT_QUOTE,
            &phrase,
            vec![vector_detection(16, 8, 10, 0.70), vector_detection(19, 21, 1, 0.68)],
            1,
        );
        assert!(out[0].confidence < AUTO_QUEUE_THRESHOLD);
    }

    #[test]
    fn unresolved_vector_detections_are_skipped() {
        let mut unresolved = vector_detection(0, 0, 0, 0.9);
        unresolved.verse_ref.book_number = 0;
        let out = combine_semantic(LONG_QUOTE, &[], vec![unresolved], 1);
        assert!(out.is_empty());
    }

    #[test]
    fn output_sorted_by_confidence_descending() {
        let out = combine_semantic(
            LONG_QUOTE,
            &[
                fts(FtsTier::And, -1.0, 43, 3, 16),   // 0.50
                fts(FtsTier::Phrase, -8.0, 59, 1, 22), // 0.82
                fts(FtsTier::And, -5.0, 19, 23, 1),    // 0.70
            ],
            vec![],
            1,
        );
        let confs: Vec<f64> = out.iter().map(|d| d.confidence).collect();
        let mut sorted = confs.clone();
        sorted.sort_by(|a, b| b.partial_cmp(a).unwrap());
        assert_eq!(confs, sorted);
    }
}
