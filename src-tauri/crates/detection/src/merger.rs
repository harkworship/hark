use std::time::Instant;

use crate::types::{Detection, DetectionSource};

/// Detections below this confidence are dropped.
const DEFAULT_CONFIDENCE_THRESHOLD: f64 = 0.45;

/// Detections at or above this confidence are auto-queued.
const DEFAULT_AUTO_QUEUE_THRESHOLD: f64 = 0.80;

/// Minimum gap between auto-queued results, in milliseconds.
const DEFAULT_COOLDOWN_MS: u64 = 2500;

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
    confidence_threshold: f64,
    auto_queue_threshold: f64,
    cooldown_ms: u64,
    last_auto_display: Option<Instant>,
}

impl DetectionMerger {
    pub fn new() -> Self {
        Self {
            confidence_threshold: DEFAULT_CONFIDENCE_THRESHOLD,
            auto_queue_threshold: DEFAULT_AUTO_QUEUE_THRESHOLD,
            cooldown_ms: DEFAULT_COOLDOWN_MS,
            last_auto_display: None,
        }
    }

    /// Drops semantic hits that duplicate a direct hit, sorts by confidence,
    /// and removes anything below `confidence_threshold`. Items at or above
    /// `auto_queue_threshold` are auto-queued, unless the last auto-queue was
    /// less than `cooldown_ms` ago.
    pub fn merge(
        &mut self,
        direct: Vec<Detection>,
        semantic: Vec<Detection>,
    ) -> Vec<MergedDetection> {
        let mut all: Vec<Detection> = Vec::with_capacity(direct.len() + semantic.len());
        all.extend(direct);

        for s in semantic {
            let dominated = all.iter().any(|d| {
                matches!(d.source, DetectionSource::DirectReference)
                    && d.verse_ref.book_number == s.verse_ref.book_number
                    && d.verse_ref.chapter == s.verse_ref.chapter
                    && d.verse_ref.verse_start == s.verse_ref.verse_start
            });
            if !dominated {
                all.push(s);
            }
        }

        all.sort_by(|a, b| {
            b.confidence
                .partial_cmp(&a.confidence)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        all.retain(|d| d.confidence >= self.confidence_threshold);

        let now = Instant::now();
        let cooldown_ok = match self.last_auto_display {
            #[expect(clippy::cast_possible_truncation, reason = "cooldown millis won't exceed u64")]
            Some(last) => now.duration_since(last).as_millis() as u64 >= self.cooldown_ms,
            None => true,
        };

        let mut results = Vec::with_capacity(all.len());
        for detection in all {
            let auto_queued =
                detection.confidence >= self.auto_queue_threshold && cooldown_ok;
            if auto_queued {
                self.last_auto_display = Some(now);
            }
            results.push(MergedDetection {
                detection,
                auto_queued,
            });
        }

        results
    }

    pub fn set_confidence_threshold(&mut self, threshold: f64) {
        self.confidence_threshold = threshold;
    }

    pub fn set_auto_queue_threshold(&mut self, threshold: f64) {
        self.auto_queue_threshold = threshold;
    }

    pub fn set_cooldown_ms(&mut self, ms: u64) {
        self.cooldown_ms = ms;
    }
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
    fn test_merger_empty_inputs() {
        let mut merger = DetectionMerger::new();
        let results = merger.merge(vec![], vec![]);
        assert!(results.is_empty());
    }
}
