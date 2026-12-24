use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use super::embedder::{StubEmbedder, TextEmbedder};
use super::index::{StubIndex, VectorIndex};
use crate::types::{Detection, DetectionSource, VerseRef};
use crate::DetectionError;

/// Results with lower cosine similarity are dropped.
pub const DEFAULT_CONFIDENCE_THRESHOLD: f64 = 0.50;

/// Fewer words than this carry too little meaning to embed usefully.
const MIN_WORDS: usize = 5;

/// Most verses a search returns.
const MAX_HITS: usize = 5;

/// How deep a search looks. The verse at this rank shows how
/// close an ordinary verse comes to the sentence, which [`VectorHits::crowd`]
/// reports. The index scans every verse anyway, so looking deeper costs
/// nothing.
const CROWD_RANK: usize = 10;

/// What one vector search found.
#[derive(Debug, Default)]
pub struct VectorHits {
    /// Up to five verses over the similarity floor, best first.
    pub detections: Vec<Detection>,
    /// Similarity of the tenth-best verse, the level a crowd of loosely
    /// related verses reaches. A real quote stands well above it. `None` when
    /// the search ranked fewer verses.
    pub crowd: Option<f64>,
}

/// Finds verses whose meaning is close to the transcript text by embedding
/// it and searching the vector index.
pub struct SemanticDetector {
    embedder: Box<dyn TextEmbedder>,
    index: Box<dyn VectorIndex>,
}

impl SemanticDetector {
    pub fn new(embedder: Box<dyn TextEmbedder>, index: Box<dyn VectorIndex>) -> Self {
        Self { embedder, index }
    }

    /// A detector that needs no model files. Its index is empty, so it never
    /// finds anything.
    pub fn stub() -> Self {
        Self::new(Box::new(StubEmbedder::new(1024)), Box::new(StubIndex))
    }

    /// True when the index has vectors to search.
    pub fn is_ready(&self) -> bool {
        !self.index.is_empty()
    }

    /// Returns up to five verses close enough to what was said, and the crowd
    /// they stand in. The caller puts these together with the word matches.
    ///
    /// Each `VerseRef` is a placeholder of zeros and an empty name. The
    /// caller resolves it from `verse_id`.
    pub fn search(&mut self, text: &str) -> Result<VectorHits, DetectionError> {
        if !self.is_ready() || text.split_whitespace().nth(MIN_WORDS - 1).is_none() {
            return Ok(VectorHits::default());
        }

        let embedding = self.embedder.embed(text)?;
        let results = self.index.search(&embedding, CROWD_RANK)?;
        let crowd = results.get(CROWD_RANK - 1).map(|r| r.similarity);

        let now = Self::timestamp_ms();
        let mut detections = Vec::new();
        let mut seen_verse_ids = HashSet::new();
        for result in &results {
            if result.similarity >= DEFAULT_CONFIDENCE_THRESHOLD && seen_verse_ids.insert(result.verse_id) {
                detections.push(Self::make_detection(result.verse_id, result.similarity, text, now));
            }
        }

        detections.sort_by(|a, b| {
            b.confidence
                .partial_cmp(&a.confidence)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        detections.truncate(MAX_HITS);

        Ok(VectorHits { detections, crowd })
    }

    /// Searches for `query` as typed in the search UI. Returns
    /// `(verse_id, similarity)` pairs with no threshold applied.
    pub fn search_query(&mut self, query: &str, k: usize) -> Result<Vec<(i64, f64)>, DetectionError> {
        let embedding = self.embedder.embed(query)?;
        let found = self.index.search(&embedding, k)?;
        Ok(found.iter().map(|r| (r.verse_id, r.similarity)).collect())
    }

    #[expect(clippy::cast_possible_truncation, reason = "timestamp millis won't exceed u64 for centuries")]
    fn timestamp_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    fn make_detection(verse_id: i64, similarity: f64, snippet: &str, detected_at: u64) -> Detection {
        Detection {
            verse_ref: VerseRef {
                book_number: 0,
                book_name: String::new(),
                chapter: 0,
                verse_start: 0,
                verse_end: None,
            },
            verse_id: Some(verse_id),
            confidence: similarity,
            source: DetectionSource::Semantic {
                similarity,
            },
            transcript_snippet: snippet.to_string(),
            detected_at,
            is_chapter_only: false,
            from_memory: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::semantic::index::SearchResult;

    /// A fake index that always returns a fixed set of results.
    struct FakeIndex {
        results: Vec<SearchResult>,
    }

    impl VectorIndex for FakeIndex {
        fn search(&self, _query: &[f32], k: usize) -> Result<Vec<SearchResult>, DetectionError> {
            Ok(self.results.iter().take(k).cloned().collect())
        }

        fn len(&self) -> usize {
            self.results.len()
        }
    }

    #[test]
    fn test_stub_returns_empty() {
        let mut detector = SemanticDetector::stub();
        let hits = detector.search("for God so loved the world").unwrap();
        assert!(hits.detections.is_empty());
    }

    #[test]
    fn test_stub_is_not_ready() {
        let detector = SemanticDetector::stub();
        assert!(!detector.is_ready());
    }

    #[test]
    fn test_detection_with_fake_index() {
        let fake_results = vec![
            SearchResult {
                verse_id: 1001,
                similarity: 0.85,
            },
            SearchResult {
                verse_id: 1002,
                similarity: 0.20,
            },
        ];

        let mut detector = SemanticDetector::new(
            Box::new(StubEmbedder::new(128)),
            Box::new(FakeIndex {
                results: fake_results,
            }),
        );

        assert!(detector.is_ready());

        let hits =
            detector.search("for God so loved the world that he gave his only begotten son").unwrap();

        // The 0.20 result must be filtered out.
        assert_eq!(hits.detections.len(), 1);
        assert_eq!(hits.detections[0].verse_id, Some(1001));
        assert!((hits.detections[0].confidence - 0.85).abs() < f64::EPSILON);
        assert!(matches!(
            hits.detections[0].source,
            DetectionSource::Semantic { .. }
        ));

        // Too few words to mean anything, so nothing is embedded.
        assert!(detector.search("so loved the world").unwrap().detections.is_empty());
    }

    #[test]
    fn a_search_reports_the_tenth_best_verse_as_the_crowd() {
        let results = (0..12)
            .map(|i: i32| SearchResult { verse_id: 2000 + i64::from(i), similarity: 0.80 - 0.02 * f64::from(i) })
            .collect();
        let mut detector = SemanticDetector::new(Box::new(StubEmbedder::new(128)), Box::new(FakeIndex { results }));
        let hits = detector.search("let not your heart be troubled, believe in God").unwrap();
        assert_eq!(hits.detections.len(), 5);
        assert!((hits.crowd.unwrap() - 0.62).abs() < 1e-9);

        let results = vec![SearchResult { verse_id: 1001, similarity: 0.70 }];
        let mut detector = SemanticDetector::new(Box::new(StubEmbedder::new(128)), Box::new(FakeIndex { results }));
        assert_eq!(detector.search("let not your heart be troubled, believe in God").unwrap().crowd, None);
    }

    #[test]
    fn a_search_that_breaks_says_so() {
        struct BrokenIndex;
        impl VectorIndex for BrokenIndex {
            fn search(&self, _query: &[f32], _k: usize) -> Result<Vec<SearchResult>, DetectionError> {
                Err(DetectionError::Internal("the vectors are gone".into()))
            }

            fn len(&self) -> usize {
                1
            }
        }

        let mut detector = SemanticDetector::new(Box::new(StubEmbedder::new(128)), Box::new(BrokenIndex));
        assert!(detector.search_query("the prodigal son", 10).is_err());
        assert!(detector.search("let not your heart be troubled, believe in God").is_err());
    }
}
