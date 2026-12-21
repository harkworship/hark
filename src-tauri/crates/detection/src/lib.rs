//! Real-time Bible verse detection for the Hark application.
//!
//! Finds Bible references in sermon transcripts. [`DirectDetector`] matches
//! spoken references with patterns and Aho-Corasick. [`SemanticDetector`]
//! embeds the text with ONNX and searches a vector index. [`DetectionPipeline`]
//! runs both and merges the results into [`Detection`] values that point at a
//! [`VerseRef`].
//!
//! The `onnx` feature turns on local embedding with ONNX Runtime. The
//! `vector-search` feature turns on the HNSW index.

pub mod types;
pub mod error;
pub mod direct;
pub mod semantic;
pub mod merger;
pub mod hybrid;
pub mod quote;
pub mod early;
pub mod pipeline;
pub mod sentence_buffer;
pub mod reading_mode;
pub mod songs;
pub mod hymnal_names;

pub use types::*;
pub use error::*;
pub use direct::detector::DirectDetector;
pub use songs::{SongQuery, SongSpotter, TitleCandidate};
pub use hymnal_names::{book_for, family_twi, hymnal_named, same_pack, HymnalName, NamedBook, code_hymnal, HYMNAL_NAMES};
pub use semantic::detector::{SemanticDetector, VectorHits};
pub use merger::{DetectionMerger, MergedDetection};
pub use pipeline::DetectionPipeline;
pub use sentence_buffer::SentenceBuffer;
pub use reading_mode::{ReadingMode, ReadingAdvance, ChapterChange};

#[cfg(feature = "onnx")]
pub use semantic::onnx_embedder::{Acceleration, OnnxEmbedder};

#[cfg(feature = "vector-search")]
pub use semantic::hnsw_index::HnswVectorIndex;
