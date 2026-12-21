//! Combines FTS5 results and vector detections for the live semantic path.
//! The caller resolves verse refs first, so this module never touches the
//! database. Confidence is set like this:
//!
//! - Phrase tier gets 0.82 for a long quote and 0.72 for a short one.
//! - AND tier maps BM25 rank onto 0.50 to 0.70 with min-max scaling. From
//!   fewer than 4 different significant words it gets 0.40 and only backs a
//!   vector hit.
//! - Vector hits keep their cosine similarity, less 0.15 when the verse shares
//!   none of the sentence's telling words ([`weigh_vector_hit`]).
//! - A verse found by both takes the higher score plus 0.08, capped at 0.95.
//! - Only the best candidate can reach the 0.80 auto-queue line.

use hark_bible::{distinct_significant_word_count, significant_word_count, FtsTier, TieredBm25Result};

pub use crate::merger::{AGREEMENT_BOOST, BOOST_CAP};
use crate::merger::{rank, DEFAULT_AUTO_QUEUE_THRESHOLD};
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

/// Lowers a resolved vector hit whose verse shares no telling word with what
/// was said. A sentence with no telling words at all keeps its score.
pub fn weigh_vector_hit(detection: &mut Detection, said: &str, verse_text: &str) {
    if crate::quote::word_agreement(said, verse_text) == Some(0.0) {
        detection.confidence -= NO_SHARED_WORDS_PENALTY;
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
        });
    }

    out.extend(vector.into_iter().filter(|detection| detection.verse_ref.book_number > 0));
    rank(&mut out);
    // One sentence quotes one verse, so only the best match can be sure. The
    // rest stay suggestions, as "the beginning of knowledge" next to "the
    // beginning of wisdom".
    for d in out.iter_mut().skip(1) {
        d.confidence = d.confidence.min(DEFAULT_AUTO_QUEUE_THRESHOLD - 0.01);
    }
    out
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
        // The best rank (-5.0) maps to 0.70 and the worst (-1.0) to 0.50.
        let out = combine_semantic(
            LONG_QUOTE,
            &[
                fts(FtsTier::And, -5.0, 59, 1, 22),
                fts(FtsTier::And, -1.0, 43, 3, 16),
            ],
            vec![],
            1,
        );
        assert_eq!(out.len(), 2);
        let best = out.iter().find(|d| d.verse_ref.book_number == 59).unwrap();
        let worst = out.iter().find(|d| d.verse_ref.book_number == 43).unwrap();
        assert!((best.confidence - AND_MAX_CONFIDENCE).abs() < 1e-9);
        assert!((worst.confidence - AND_MIN_CONFIDENCE).abs() < 1e-9);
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
        weigh_vector_hit(&mut wrong, said, "And it shall be, if he say unto thee, I will not go away from thee;");
        let mut right = vector_detection(58, 13, 5, 0.61);
        weigh_vector_hit(&mut right, said, "for he hath said, I will never leave thee, nor forsake thee.");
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
        assert!(out[0].confidence >= DEFAULT_AUTO_QUEUE_THRESHOLD);
        assert!(out[1].confidence < DEFAULT_AUTO_QUEUE_THRESHOLD);
        assert!(out[1].confidence > 0.70, "it stays a strong suggestion");
    }

    #[test]
    fn a_sentence_without_telling_words_keeps_its_vector_score() {
        let mut d = vector_detection(62, 4, 8, 0.70);
        weigh_vector_hit(&mut d, "God is good.", "He that loveth not knoweth not God; for God is love.");
        assert!((d.confidence - 0.70).abs() < 1e-9);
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
