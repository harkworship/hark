use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use super::cache::EmbeddingCache;
use super::chunker::Chunker;
use super::embedder::{StubEmbedder, TextEmbedder};
use super::ensemble::EnsembleSearcher;
use super::index::{StubIndex, VectorIndex};
use super::synonyms::SynonymExpander;
use crate::types::{Detection, DetectionSource, VerseRef};

/// Number of text chunks the embedding cache holds.
const DEFAULT_CACHE_CAPACITY: usize = 256;

/// Results with lower cosine similarity are dropped.
pub const DEFAULT_CONFIDENCE_THRESHOLD: f64 = 0.50;

/// Most verses a search returns.
const MAX_HITS: usize = 5;

/// How deep a single-embedding search looks. The verse at this rank shows how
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
    /// the search ranked fewer verses or ran the synonym ensemble.
    pub crowd: Option<f64>,
}

/// Finds verses whose meaning is close to the transcript text by embedding
/// it and searching the vector index.
pub struct SemanticDetector {
    embedder: Box<dyn TextEmbedder>,
    index: Box<dyn VectorIndex>,
    #[allow(dead_code)]
    chunker: Chunker,
    cache: EmbeddingCache,
    confidence_threshold: f64,
    #[allow(dead_code)]
    synonym_expander: SynonymExpander,
    ensemble: EnsembleSearcher,
    /// True runs the three-way ensemble search, which catches paraphrases.
    /// False embeds the text once, which is about three times cheaper.
    use_synonyms: bool,
}

impl SemanticDetector {
    pub fn new(embedder: Box<dyn TextEmbedder>, index: Box<dyn VectorIndex>) -> Self {
        Self {
            embedder,
            index,
            chunker: Chunker::new(),
            cache: EmbeddingCache::new(DEFAULT_CACHE_CAPACITY),
            confidence_threshold: DEFAULT_CONFIDENCE_THRESHOLD,
            synonym_expander: SynonymExpander::new(),
            ensemble: EnsembleSearcher::new(),
            use_synonyms: false, // toggle_paraphrase_detection turns this on
        }
    }

    /// A detector that needs no model files. Its index is empty, so it never
    /// finds anything.
    pub fn stub() -> Self {
        Self::new(Box::new(StubEmbedder::new(1024)), Box::new(StubIndex))
    }

    /// Switches between ensemble search and a single embedding.
    pub fn set_use_synonyms(&mut self, enabled: bool) {
        self.use_synonyms = enabled;
    }

    pub fn use_synonyms(&self) -> bool {
        self.use_synonyms
    }

    /// True when the index has vectors to search.
    pub fn is_ready(&self) -> bool {
        !self.index.is_empty()
    }

    /// Returns up to five verses whose similarity to `text` clears the
    /// confidence threshold.
    ///
    /// Each `VerseRef` is a placeholder of zeros and an empty name. The
    /// caller resolves it from `verse_id`.
    pub fn detect(&mut self, text: &str) -> Vec<Detection> {
        self.search(text).detections
    }

    /// Like [`Self::detect`], and also reports the crowd level.
    pub fn search(&mut self, text: &str) -> VectorHits {
        if !self.is_ready() {
            return VectorHits::default();
        }

        let mut detections = Vec::new();
        let mut crowd = None;

        if self.use_synonyms {
            // About three embed calls: the original text, a synonym rewrite
            // and a concept query.
            match self.ensemble.search(
                text,
                self.embedder.as_ref(),
                self.index.as_ref(),
                MAX_HITS,
            ) {
                Ok(results) => {
                    let now = Self::timestamp_ms();
                    for result in results {
                        if result.best_similarity >= self.confidence_threshold {
                            detections.push(Self::make_detection(
                                result.verse_id,
                                result.best_similarity,
                                text,
                                now,
                            ));
                        }
                    }
                }
                Err(e) => {
                    log::warn!("[SEMANTIC] Ensemble search failed: {e}");
                }
            }
        } else {
            // One embed call. This works well for exact quotes.
            let Ok(embedding) = self.embedder.embed(text) else { return VectorHits::default() };

            let Ok(results) = self.index.search(&embedding, CROWD_RANK) else { return VectorHits::default() };
            crowd = results.get(CROWD_RANK - 1).map(|r| r.similarity);

            self.cache
                .insert(text.to_string(), (embedding, results.clone()));

            let now = Self::timestamp_ms();
            let mut seen_verse_ids = HashSet::new();
            for result in &results {
                if result.similarity >= self.confidence_threshold
                    && seen_verse_ids.insert(result.verse_id)
                {
                    detections.push(Self::make_detection(
                        result.verse_id,
                        result.similarity,
                        text,
                        now,
                    ));
                }
            }
        }

        detections.sort_by(|a, b| {
            b.confidence
                .partial_cmp(&a.confidence)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        detections.truncate(MAX_HITS);

        VectorHits { detections, crowd }
    }

    pub fn set_confidence_threshold(&mut self, threshold: f64) {
        self.confidence_threshold = threshold;
    }

    /// Searches for `query` as typed in the search UI. Returns
    /// `(verse_id, similarity)` pairs with no threshold applied.
    pub fn search_query(&mut self, query: &str, k: usize) -> Vec<(i64, f64)> {
        if !self.is_ready() {
            return vec![];
        }
        let Ok(embedding) = self.embedder.embed(query) else { return vec![] };
        match self.index.search(&embedding, k) {
            Ok(results) => results.iter().map(|r| (r.verse_id, r.similarity)).collect(),
            Err(_) => vec![],
        }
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
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::semantic::index::SearchResult;
    use crate::DetectionError;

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
        let results = detector.detect("for God so loved the world");
        assert!(results.is_empty());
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

        let detections =
            detector.detect("for God so loved the world that he gave his only begotten son");

        // The 0.20 result must be filtered out.
        assert!(!detections.is_empty());
        for d in &detections {
            assert!(d.confidence >= 0.35);
            assert!(matches!(
                d.source,
                DetectionSource::Semantic { .. }
            ));
        }
    }

    #[test]
    fn a_search_reports_the_tenth_best_verse_as_the_crowd() {
        let results = (0..12)
            .map(|i: i32| SearchResult { verse_id: 2000 + i64::from(i), similarity: 0.80 - 0.02 * f64::from(i) })
            .collect();
        let mut detector = SemanticDetector::new(Box::new(StubEmbedder::new(128)), Box::new(FakeIndex { results }));
        let hits = detector.search("let not your heart be troubled, believe in God");
        assert_eq!(hits.detections.len(), 5);
        assert!((hits.crowd.unwrap() - 0.62).abs() < 1e-9);

        let results = vec![SearchResult { verse_id: 1001, similarity: 0.70 }];
        let mut detector = SemanticDetector::new(Box::new(StubEmbedder::new(128)), Box::new(FakeIndex { results }));
        assert_eq!(detector.search("let not your heart be troubled, believe in God").crowd, None);
    }

    #[test]
    fn test_threshold_adjustment() {
        let fake_results = vec![SearchResult {
            verse_id: 1001,
            similarity: 0.60,
        }];

        let mut detector = SemanticDetector::new(
            Box::new(StubEmbedder::new(128)),
            Box::new(FakeIndex {
                results: fake_results,
            }),
        );

        // 0.60 clears the default threshold of 0.50.
        let detections = detector.detect("for God so loved the world that he gave his son");
        assert!(!detections.is_empty());

        detector.set_confidence_threshold(0.70);
        let detections = detector.detect("whoever believes in him shall not perish but have everlasting life");
        assert!(detections.is_empty());
    }
}
