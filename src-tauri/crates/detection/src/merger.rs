use std::time::{Duration, Instant};

use crate::types::{Detection, DetectionSource};

/// Detections below this confidence are dropped.
const CONFIDENCE_THRESHOLD: f64 = 0.45;

/// Detections at or above this confidence are auto-queued.
pub(crate) const AUTO_QUEUE_THRESHOLD: f64 = 0.80;

/// Minimum gap between auto-queued results, in milliseconds.
const DEFAULT_COOLDOWN: Duration = Duration::from_millis(2_500);

pub const AGREEMENT_BOOST: f64 = 0.08;
pub const BOOST_CAP: f64 = 0.95;

/// A detection after merging, with an auto-queue flag.
#[derive(Debug, Clone, PartialEq)]
pub struct MergedDetection {
    pub detection: Detection,
    pub auto_queued: bool,
}

/// Merges direct and semantic detections into one ranked list.
///
/// When both find the same book, chapter and `verse_start`, the direct
/// detection wins. Direct hits score at least 0.90 and are more reliable.
///
/// Results above the auto-queue threshold get `auto_queued = true` so the UI
/// shows them right away. A cooldown stops a burst of them from flooding the
/// screen.
pub struct DetectionMerger {
    cooldown: Duration,
    last_auto_display: Option<Instant>,
}

impl DetectionMerger {
    pub fn new() -> Self {
        Self {
            cooldown: DEFAULT_COOLDOWN,
            last_auto_display: None,
        }
    }

    /// Drops semantic hits that duplicate a direct hit, sorts by confidence,
    /// and removes anything below [`CONFIDENCE_THRESHOLD`]. Items at or above
    /// [`AUTO_QUEUE_THRESHOLD`] are auto-queued, unless the last auto-queue was
    /// less than `cooldown` ago.
    pub fn merge(
        &mut self,
        mut direct: Vec<Detection>,
        semantic: Vec<Detection>,
    ) -> Vec<MergedDetection> {
        let mut all = if direct.is_empty() {
            semantic
        } else {
            direct.extend(semantic);
            direct
        };
        rank(&mut all);
        if all.is_empty() {
            return Vec::new();
        }
        all.retain(|detection| detection.confidence >= CONFIDENCE_THRESHOLD);
        let now = Instant::now();
        let cooling_down = self.last_auto_display.is_some_and(|last| now.duration_since(last) < self.cooldown);
        all.into_iter()
            .map(|detection| {
                // A whole chapter is never shown by itself, only put on the schedule, so it
                // neither waits for nor starts the cooldown.
                let sure = detection.confidence >= AUTO_QUEUE_THRESHOLD;
                let auto_queued = sure && (detection.is_chapter_only || !cooling_down);
                if auto_queued && !detection.is_chapter_only {
                    self.last_auto_display = Some(now);
                }
                MergedDetection {
                    detection,
                    auto_queued,
                }
            })
            .collect()
    }

    pub fn set_cooldown_ms(&mut self, ms: u64) {
        self.cooldown = Duration::from_millis(ms);
    }
}

pub(crate) fn rank(candidates: &mut Vec<Detection>) {
    candidates.retain(|candidate| candidate.confidence.is_finite());
    let mut index = 0;
    while index + 1 < candidates.len() {
        let mut next = index + 1;
        let mut evidence: Option<Detection> = None;
        while next < candidates.len() {
            if !same_verse(&candidates[index], &candidates[next]) {
                next += 1;
                continue;
            }
            let mut duplicate = candidates.remove(next);
            let winner = &mut candidates[index];
            let winner_order = source_order(winner);
            let duplicate_order = source_order(&duplicate);
            if duplicate_order > winner_order
                || (duplicate_order == winner_order
                    && (duplicate.confidence, duplicate.verse_ref.verse_end)
                        > (winner.confidence, winner.verse_ref.verse_end))
            {
                std::mem::swap(winner, &mut duplicate);
            }
            // A vector hit weighed down below the floor (a prayer, no shared words) is no
            // agreement.
            if matches!(duplicate.source, DetectionSource::Semantic { .. })
                && duplicate.confidence >= CONFIDENCE_THRESHOLD
                && !evidence.as_ref().is_some_and(|other| duplicate.confidence <= other.confidence)
            {
                evidence = Some(duplicate);
            }
        }
        let winner = &mut candidates[index];
        if let (DetectionSource::QuoteMatch { score }, Some(vector)) =
            (&mut winner.source, evidence)
        {
            winner.confidence =
                (winner.confidence.max(vector.confidence) + AGREEMENT_BOOST).min(BOOST_CAP);
            *score = winner.confidence;
            winner.verse_id = winner.verse_id.or(vector.verse_id);
        }
        index += 1;
    }
    candidates.sort_by(|left, right| right.confidence.total_cmp(&left.confidence));
}

fn source_order(detection: &Detection) -> u8 {
    match detection.source {
        DetectionSource::DirectReference if detection.is_chapter_only => 0,
        DetectionSource::Semantic { .. } => 1,
        DetectionSource::QuoteMatch { .. } => 2,
        DetectionSource::DirectReference => 3,
    }
}

fn same_verse(left: &Detection, right: &Detection) -> bool {
    let left_ref = &left.verse_ref;
    let right_ref = &right.verse_ref;
    if left_ref.book_number == 0 || right_ref.book_number == 0 {
        return left.verse_id.is_some() && left.verse_id == right.verse_id;
    }
    (left_ref.book_number, left_ref.chapter, left_ref.verse_start)
        == (
            right_ref.book_number,
            right_ref.chapter,
            right_ref.verse_start,
        )
}

impl Default for DetectionMerger {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{DetectionSource, VerseRef};

    fn make_detection(
        book_number: i32,
        book_name: &str,
        chapter: i32,
        verse_start: i32,
        confidence: f64,
        source: DetectionSource,
    ) -> Detection {
        Detection {
            verse_ref: VerseRef {
                book_number,
                book_name: book_name.to_string(),
                chapter,
                verse_start,
                verse_end: None,
            },
            verse_id: None,
            confidence,
            source,
            transcript_snippet: format!("{book_name} {chapter}:{verse_start}"),
            detected_at: 0,
            is_chapter_only: false,
            from_memory: false,
        }
    }

    #[test]
    fn test_merger_dedup_keeps_direct() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.72,
            DetectionSource::Semantic { similarity: 0.72 },
        )];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 1);
        assert!(matches!(
            results[0].detection.source,
            DetectionSource::DirectReference
        ));
        assert!((results[0].detection.confidence - 0.96).abs() < f64::EPSILON);
    }

    #[test]
    fn test_merger_keeps_distinct_verses() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![make_detection(
            45,
            "Romans",
            8,
            28,
            0.65,
            DetectionSource::Semantic { similarity: 0.65 },
        )];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].detection.verse_ref.book_name, "John");
        assert_eq!(results[1].detection.verse_ref.book_name, "Romans");
    }

    #[test]
    fn test_merger_drops_below_threshold() {
        let mut merger = DetectionMerger::new();

        let direct = vec![];
        let semantic = vec![
            make_detection(
                43,
                "John",
                3,
                16,
                0.50,
                DetectionSource::Semantic { similarity: 0.50 },
            ),
            make_detection(
                45,
                "Romans",
                8,
                28,
                0.20, // below the 0.45 threshold
                DetectionSource::Semantic { similarity: 0.20 },
            ),
        ];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].detection.verse_ref.book_name, "John");
    }

    #[test]
    fn test_merger_auto_queue() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];

        let results = merger.merge(direct, vec![]);
        assert_eq!(results.len(), 1);
        assert!(results[0].auto_queued);
    }

    #[test]
    fn a_whole_chapter_neither_waits_for_nor_starts_the_cooldown() {
        let mut merger = DetectionMerger::new();
        let mut chapter = make_detection(43, "John", 3, 1, 0.96, DetectionSource::DirectReference);
        chapter.is_chapter_only = true;
        let verse = |v| make_detection(43, "John", 3, v, 0.96, DetectionSource::DirectReference);
        assert!(merger.merge(vec![chapter.clone()], vec![])[0].auto_queued);
        assert!(merger.merge(vec![verse(16)], vec![])[0].auto_queued, "said right after the chapter");
        assert!(!merger.merge(vec![verse(17)], vec![])[0].auto_queued, "inside the cooldown");
        assert!(merger.merge(vec![chapter], vec![])[0].auto_queued, "a chapter doesn't wait");
    }

    #[test]
    fn test_merger_auto_queue_below_threshold() {
        let mut merger = DetectionMerger::new();

        let semantic = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.50,
            DetectionSource::Semantic { similarity: 0.50 },
        )];

        let results = merger.merge(vec![], semantic);
        assert_eq!(results.len(), 1);
        assert!(!results[0].auto_queued);
    }

    #[test]
    fn test_merger_sort_order() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.90,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![
            make_detection(
                45,
                "Romans",
                8,
                28,
                0.95,
                DetectionSource::Semantic { similarity: 0.95 },
            ),
            make_detection(
                1,
                "Genesis",
                1,
                1,
                0.60,
                DetectionSource::Semantic { similarity: 0.60 },
            ),
        ];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 3);
        assert!((results[0].detection.confidence - 0.95).abs() < f64::EPSILON);
        assert!((results[1].detection.confidence - 0.90).abs() < f64::EPSILON);
        assert!((results[2].detection.confidence - 0.60).abs() < f64::EPSILON);
    }

    #[test]
    fn the_surest_way_a_verse_was_heard_is_the_one_kept() {
        let verse = |confidence, source| make_detection(43, "John", 3, 1, confidence, source);
        let mut chapter = verse(0.96, DetectionSource::DirectReference);
        chapter.is_chapter_only = true;
        // From the least sure to the surest: only its chapter named, its meaning, its words,
        // its name.
        let ways = [
            chapter,
            verse(0.94, DetectionSource::Semantic { similarity: 0.94 }),
            verse(0.92, DetectionSource::QuoteMatch { score: 0.92 }),
            verse(0.90, DetectionSource::DirectReference),
        ];
        for (at, surer) in ways.iter().enumerate() {
            for other in &ways[..at] {
                for mut heard in [vec![surer.clone(), other.clone()], vec![other.clone(), surer.clone()]] {
                    rank(&mut heard);
                    assert_eq!(heard.len(), 1);
                    assert_eq!(source_order(&heard[0]), source_order(surer), "{surer:?} and {other:?}");
                }
            }
        }
    }

    #[test]
    fn test_merger_empty_inputs() {
        let mut merger = DetectionMerger::new();
        let results = merger.merge(vec![], vec![]);
        assert!(results.is_empty());
    }
}
