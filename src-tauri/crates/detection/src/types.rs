use serde::{Deserialize, Serialize};

/// A reference to a specific Bible verse or verse range.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Hash)]
pub struct VerseRef {
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse_start: i32,
    pub verse_end: Option<i32>,
}

/// Indicates how a detection was made.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub enum DetectionSource {
    DirectReference,
    /// FTS5 match against verse text, from the phrase or AND tier.
    ///
    /// `score` comes from the tier and the BM25 rank. It always equals the
    /// parent `Detection.confidence` when built. It is copied here so callers
    /// can read the lexical score from the source alone.
    QuoteMatch { score: f64 },
    Semantic { similarity: f64 },
}

/// A single detected Bible reference in transcript text.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Detection {
    pub verse_ref: VerseRef,
    /// `verses.id` from semantic search. Direct detections leave it unset and
    /// use `verse_ref`.
    pub verse_id: Option<i64>,
    pub confidence: f64,
    pub source: DetectionSource,
    pub transcript_snippet: String,
    pub detected_at: u64,
    /// Set when the speaker named a chapter but no verse yet. The verse
    /// defaults to 1 and may change once the speaker says it.
    #[serde(default)]
    pub is_chapter_only: bool,
    /// The words named no chapter ("verse two"), so it is the one of a passage already sent.
    /// The app checks what went on screen since.
    #[serde(default)]
    pub from_memory: bool,
}
