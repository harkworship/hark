//! Pure combination logic for the live hybrid semantic path (spec §2.2).
//!
//! Takes tier-tagged FTS5 results and raw vector detections (verse refs
//! already resolved by the caller — this module is DB-free) and produces
//! honest-confidence detections:
//!
//! - phrase tier → quote confidence (0.82 long / 0.72 short)
//! - AND tier → BM25 min-max normalized into 0.50–0.70
//! - vector → raw cosine similarity, unchanged
//! - verse found by both FTS5 and vector → max(both) + 0.08, cap 0.95

use std::cmp::Ordering;

use hark_bible::{significant_word_count, FtsTier, TieredBm25Result};

use crate::types::{Detection, DetectionSource, VerseRef};

/// Confidence for a phrase-tier hit with ≥ [`QUOTE_LONG_MIN_WORDS`]
/// significant words — reciting 6+ significant words of a verse is as strong
/// a signal as a spoken reference, so this may auto-queue (≥0.80).
pub const QUOTE_LONG_CONFIDENCE: f64 = 0.82;

/// Confidence for a shorter phrase-tier hit (suggestion only).
pub const QUOTE_SHORT_CONFIDENCE: f64 = 0.72;

/// Significant-word threshold separating long from short quotes.
pub const QUOTE_LONG_MIN_WORDS: usize = 6;

/// AND-tier confidences are min-max normalized into this band.
pub const AND_MIN_CONFIDENCE: f64 = 0.50;
pub const AND_MAX_CONFIDENCE: f64 = 0.70;

/// A single AND-tier result has no distribution to normalize — middle band.
pub const AND_SINGLE_CONFIDENCE: f64 = 0.60;

/// Practical epsilon for the AND-tier spread guard.
///
/// `f64::EPSILON` (~2.2e-16) is too tight: BM25 ranks for near-identical
/// verses can differ by floating-point dust (~1e-10) and still slip past the
/// guard into a near-zero division that amplifies noise into meaningless
/// confidence spread. 1e-9 is wide enough to absorb real floating-point
/// rounding while remaining far below any difference that reflects genuine
/// relevance ordering.
const AND_SPREAD_EPSILON: f64 = 1e-9;

/// Boost applied when FTS5 and vector agree on the same verse.
pub const AGREEMENT_BOOST: f64 = 0.08;

/// Confidence ceiling after the agreement boost.
pub const BOOST_CAP: f64 = 0.95;

/// Compare two verse references for point-identity (chapter + `verse_start`).
///
/// Both inputs on this path always carry `verse_end: None`: FTS entries are
/// built from point triples (book, chapter, verse) and `SemanticDetector`
/// emits point refs. The comparison therefore deliberately ignores `verse_end`.
/// If range-bearing refs ever flow in here the comparison must be revisited.
fn same_verse(a: &VerseRef, b: &VerseRef) -> bool {
    a.book_number == b.book_number
        && a.chapter == b.chapter
        && a.verse_start == b.verse_start
}

/// Combine FTS5 live-tier results with raw vector detections.
///
/// `vector` detections must have `verse_ref` resolved by the caller
/// (unresolved entries — `book_number == 0` — are skipped: they cannot be
/// deduplicated or displayed). Output is sorted by confidence descending;
/// the caller routes it through the shared managed `DetectionMerger`.
pub fn combine_semantic(
    query: &str,
    fts: &[TieredBm25Result],
    vector: Vec<Detection>,
    now_ms: u64,
) -> Vec<Detection> {
    // AND-tier normalization base: BM25 ranks are negative, more negative =
    // more relevant. Min-max over THIS query's AND results only.
    let and_ranks: Vec<f64> = fts
        .iter()
        .filter(|r| r.tier == FtsTier::And)
        .map(|r| r.rank)
        .collect();
    let best = and_ranks.iter().copied().fold(f64::INFINITY, f64::min);
    let worst = and_ranks.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let and_spread = worst - best;

    let quote_confidence = if significant_word_count(query) >= QUOTE_LONG_MIN_WORDS {
        QUOTE_LONG_CONFIDENCE
    } else {
        QUOTE_SHORT_CONFIDENCE
    };

    let mut out: Vec<Detection> = Vec::with_capacity(fts.len() + vector.len());
    for r in fts {
        let confidence = match r.tier {
            FtsTier::Phrase => quote_confidence,
            FtsTier::And => {
                if and_ranks.len() <= 1 || and_spread < AND_SPREAD_EPSILON {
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

    // Merge vector detections: agreement boost on overlap, append otherwise.
    for v in vector {
        if v.verse_ref.book_number == 0 {
            continue; // caller could not resolve the verse_id — undisplayable
        }
        if let Some(existing) = out.iter_mut().find(|d| same_verse(&d.verse_ref, &v.verse_ref)) {
            existing.confidence =
                (existing.confidence.max(v.confidence) + AGREEMENT_BOOST).min(BOOST_CAP);
            if existing.verse_id.is_none() {
                existing.verse_id = v.verse_id;
            }
        } else {
            out.push(v); // raw cosine similarity, source Semantic — unchanged
        }
    }

    out.sort_by(|a, b| b.confidence.partial_cmp(&a.confidence).unwrap_or(Ordering::Equal));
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
        // rank -5.0 (best) → 0.70; rank -1.0 (worst) → 0.50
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
        // BM25 ranks can differ by floating-point dust for near-identical
        // verses; a near-zero spread must collapse to the middle band, not
        // amplify the noise through the min-max division.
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
        // phrase 0.82 + vector 0.75 on the same verse → 0.90, one entry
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

        // cap: AND 0.60 + vector 0.90 → max 0.90 + 0.08 = 0.98 → capped 0.95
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
