use crate::direct::detector::DirectDetector;
use crate::merger::{DetectionMerger, MergedDetection};
use crate::semantic::detector::{SemanticDetector, VectorHits};
use crate::types::Detection;

/// Shorter text carries too little meaning to embed usefully.
const MIN_WORDS_FOR_VECTOR: usize = 5;

/// Runs direct detection, semantic search and the merger on a transcript
/// segment. Reuse one pipeline across segments so the merger keeps its
/// cooldown state.
pub struct DetectionPipeline {
    direct: DirectDetector,
    semantic: SemanticDetector,
    merger: DetectionMerger,
}

impl DetectionPipeline {
    pub fn new() -> Self {
        Self {
            direct: DirectDetector::new(),
            semantic: SemanticDetector::stub(),
            merger: DetectionMerger::new(),
        }
    }

    /// Replace the semantic detector (e.g., after loading an ONNX model).
    pub fn set_semantic(&mut self, detector: SemanticDetector) {
        self.semantic = detector;
    }

    /// Access the direct detector for configuration.
    pub fn direct_mut(&mut self) -> &mut DirectDetector {
        &mut self.direct
    }

    /// Access the merger for threshold configuration.
    pub fn merger_mut(&mut self) -> &mut DetectionMerger {
        &mut self.merger
    }

    /// Runs direct detection, semantic search and the merge. The
    /// `detect_verses` command calls this.
    pub fn process(&mut self, text: &str) -> Vec<MergedDetection> {
        let direct_results = self.direct.detect(text);

        let semantic_results = self.detect_semantic_raw(text);
        self.merger.merge(direct_results, semantic_results)
    }

    /// Runs direct detection only, with no ONNX inference. Live transcription
    /// calls this on every `is_final` fragment.
    pub fn process_direct(&mut self, text: &str) -> Vec<MergedDetection> {
        let direct_results = self.direct.detect(text);
        self.merger.merge(direct_results, vec![])
    }

    /// Runs vector search only and returns unmerged detections. The live
    /// path combines them with FTS5 results in `hybrid::combine_semantic`,
    /// then sends them through the app's managed `DetectionMerger`. That way
    /// direct and semantic results share one cooldown.
    pub fn detect_semantic_raw(&mut self, text: &str) -> Vec<Detection> {
        self.detect_semantic_hits(text).detections
    }

    /// Like [`Self::detect_semantic_raw`], and also reports the crowd level
    /// that `hybrid::VectorField` weighs hits against.
    pub fn detect_semantic_hits(&mut self, text: &str) -> VectorHits {
        if !self.semantic.is_ready() || text.split_whitespace().nth(MIN_WORDS_FOR_VECTOR - 1).is_none() {
            return VectorHits::default();
        }
        self.semantic.search(text)
    }

    /// True once the model is loaded and the index has entries.
    pub fn has_semantic(&self) -> bool {
        self.semantic.is_ready()
    }

    /// Turns synonym expansion on or off. It helps catch paraphrases.
    pub fn set_use_synonyms(&mut self, enabled: bool) {
        self.semantic.set_use_synonyms(enabled);
    }

    pub fn use_synonyms(&self) -> bool {
        self.semantic.use_synonyms()
    }

    /// Run a standalone semantic search query (for the search UI).
    pub fn semantic_search(&mut self, query: &str, k: usize) -> Vec<(i64, f64)> {
        self.semantic.search_query(query, k)
    }

}

impl Default for DetectionPipeline {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pipeline_direct_only() {
        let mut pipeline = DetectionPipeline::new();
        let results = pipeline.process("Jesus said in John 3:16 that God loved the world");
        assert!(!results.is_empty());
        assert_eq!(results[0].detection.verse_ref.book_name, "John");
        assert_eq!(results[0].detection.verse_ref.chapter, 3);
        assert_eq!(results[0].detection.verse_ref.verse_start, 16);
    }

    #[test]
    fn test_pipeline_no_match() {
        let mut pipeline = DetectionPipeline::new();
        let results = pipeline.process("The weather is nice today");
        assert!(results.is_empty());
    }

    #[test]
    fn test_pipeline_multiple_references() {
        let mut pipeline = DetectionPipeline::new();
        let results =
            pipeline.process("Compare John 3:16 with Romans 5:8 for understanding God's love");
        assert_eq!(results.len(), 2);
    }

    #[test]
    fn test_pipeline_semantic_not_ready_by_default() {
        let pipeline = DetectionPipeline::new();
        assert!(!pipeline.has_semantic());
    }

    #[test]
    fn test_pipeline_auto_queue_for_direct() {
        let mut pipeline = DetectionPipeline::new();
        let results = pipeline.process("John 3:16");
        assert!(!results.is_empty());
        // Direct references score at least 0.90, above the default
        // auto_queue_threshold of 0.80.
        assert!(results[0].auto_queued);
    }

    #[test]
    fn test_detect_semantic_raw_stub_is_empty() {
        let mut pipeline = DetectionPipeline::new();
        // The stub returns nothing and must not panic or touch merger state.
        let results = pipeline.detect_semantic_raw("for God so loved the world that he gave");
        assert!(results.is_empty());
    }

    #[test]
    fn test_detect_semantic_raw_returns_unmerged_detections() {
        use crate::semantic::embedder::StubEmbedder;
        use crate::semantic::index::{SearchResult, VectorIndex};
        use crate::DetectionError;

        struct FakeIndex;
        impl VectorIndex for FakeIndex {
            fn search(&self, _q: &[f32], _k: usize) -> Result<Vec<SearchResult>, DetectionError> {
                Ok(vec![SearchResult { verse_id: 1001, similarity: 0.85 }])
            }
            fn len(&self) -> usize {
                1
            }
        }

        let mut pipeline = DetectionPipeline::new();
        pipeline.set_semantic(crate::SemanticDetector::new(
            Box::new(StubEmbedder::new(128)),
            Box::new(FakeIndex),
        ));
        let results = pipeline.detect_semantic_raw("for God so loved the world that he gave");
        assert_eq!(results.len(), 1);
        // Unmerged output keeps verse_id and uses the cosine as confidence.
        assert_eq!(results[0].verse_id, Some(1001));
        assert!((results[0].confidence - 0.85).abs() < f64::EPSILON);
        assert!(matches!(
            results[0].source,
            crate::types::DetectionSource::Semantic { .. }
        ));

        // Under MIN_WORDS_FOR_VECTOR nothing gets embedded.
        assert!(pipeline.detect_semantic_raw("too short").is_empty());
    }
}
