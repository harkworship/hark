#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::collections::HashSet;
use std::sync::Mutex;

use serde::Serialize;
use tauri::State;

use hark_detection::{DetectionPipeline, MergedDetection, ReadingMode};

use crate::state::{lock_or_recover, AppState};

/// Confidence assigned to the best FTS5 BM25 match (rank 0) in context search.
pub(crate) const FTS5_RANK0_CONFIDENCE: f64 = 0.75;

/// Confidence decrease per FTS5 rank position.
pub(crate) const FTS5_CONFIDENCE_DECAY: f64 = 0.04;

/// Drop FTS5 results below this confidence.
pub(crate) const FTS5_MIN_CONFIDENCE: f64 = 0.50;

/// Serializable detection result for the frontend
#[derive(Clone, Serialize)]
pub struct DetectionResult {
    pub verse_ref: String,
    pub verse_text: String,
    pub book_name: String,
    pub book_number: i32,
    pub chapter: i32,
    pub verse: i32,
    pub confidence: f64,
    pub source: String,
    pub auto_queued: bool,
    pub transcript_snippet: String,
    /// True when the reference named only a chapter. The verse defaults to 1
    /// and may be refined later.
    pub is_chapter_only: bool,
    /// The translation `verse_text` is in. The picker may have moved on by the
    /// time the frontend reads it.
    pub translation_id: i64,
}

fn source_to_string(source: &hark_detection::DetectionSource) -> String {
    match source {
        hark_detection::DetectionSource::DirectReference => "direct".to_string(),
        hark_detection::DetectionSource::QuoteMatch { .. } => "quote".to_string(),
        hark_detection::DetectionSource::Semantic { .. } => "vector".to_string(),
    }
}

/// Resolve a detection to a full verse result using the database.
///
/// Resolution order:
/// 1. By `verse_id`, for semantic detections that carry the DB primary key.
/// 2. By `book_number/chapter/verse_start` in the active translation, for
///    direct and FTS5 detections.
/// 3. The unresolved `VerseRef` fields, when no DB is available.
pub fn to_result(state: &AppState, merged: &MergedDetection) -> DetectionResult {
    let vr = &merged.detection.verse_ref;
    let vid = merged.detection.verse_id;

    let resolved = state.bible_db.as_ref().and_then(|db| {
        // Vector-based semantic detections carry a verse_id.
        if let Some(id) = vid {
            if let Ok(Some(v)) = db.get_verse_by_id(id) {
                return Some(v);
            }
        }
        // Direct and FTS5 detections need a book/chapter/verse lookup.
        if vr.book_number > 0 && vr.chapter > 0 && vr.verse_start > 0 {
            if let Ok(Some(v)) = db.get_verse(state.active_translation_id, vr.book_number, vr.chapter, vr.verse_start) {
                return Some(v);
            }
        }
        None
    });

    result(merged, resolved, state.active_translation_id)
}

/// Build the result from the verse the database found, if any. Without one
/// the text is empty and it names the active translation.
fn result(
    merged: &MergedDetection,
    resolved: Option<hark_bible::Verse>,
    active_translation_id: i64,
) -> DetectionResult {
    let vr = &merged.detection.verse_ref;
    let (reference, verse_text, book_name, book_number, chapter, verse, translation_id) = match resolved {
        Some(v) => {
            let r = format!("{} {}:{}", v.book_name, v.chapter, v.verse);
            (r, v.text, v.book_name, v.book_number, v.chapter, v.verse, v.translation_id)
        }
        None => {
            let r = format!("{} {}:{}", vr.book_name, vr.chapter, vr.verse_start);
            let name = vr.book_name.clone();
            (r, String::new(), name, vr.book_number, vr.chapter, vr.verse_start, active_translation_id)
        }
    };

    DetectionResult {
        verse_ref: reference,
        verse_text,
        book_name,
        book_number,
        chapter,
        verse,
        confidence: merged.detection.confidence,
        source: source_to_string(&merged.detection.source),
        auto_queued: merged.auto_queued,
        transcript_snippet: merged.detection.transcript_snippet.clone(),
        is_chapter_only: merged.detection.is_chapter_only,
        translation_id,
    }
}

/// Run the detection pipeline on a piece of transcript text
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn detect_verses(
    state: State<'_, Mutex<AppState>>,
    pipeline_state: State<'_, Mutex<DetectionPipeline>>,
    text: String,
) -> Result<Vec<DetectionResult>, String> {
    let merged = {
        let mut pipeline = lock_or_recover(&pipeline_state);
        pipeline.process(&text)
    };
    let app_state = lock_or_recover(&state);
    let results: Vec<DetectionResult> = merged.iter().map(|m| to_result(&app_state, m)).collect();
    Ok(results)
}

/// Check if semantic search is available
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn detection_status(
    state: State<'_, Mutex<AppState>>,
    pipeline_state: State<'_, Mutex<DetectionPipeline>>,
) -> Result<DetectionStatusResult, String> {
    let pipeline = lock_or_recover(&pipeline_state);
    let has_semantic = pipeline.has_semantic();
    let paraphrase_enabled = pipeline.use_synonyms();
    drop(pipeline);
    let app_state = lock_or_recover(&state);
    Ok(DetectionStatusResult {
        has_direct: true,
        has_semantic,
        paraphrase_enabled,
        embedder_device: app_state.embedder_device.clone(),
        whisper_device: app_state.whisper_device.clone(),
    })
}

/// Update the AI acceleration preference, "auto" or "cpu". It mirrors the
/// frontend setting. Whisper uses the new value the next time transcription
/// starts. The embedder only reads the persisted store at app boot, so it
/// needs a restart, and the settings UI tells the user that.
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn set_ai_acceleration(
    state: State<'_, Mutex<AppState>>,
    mode: String,
) -> Result<(), String> {
    let mut app_state = lock_or_recover(&state);
    app_state.ai_acceleration = if mode == "cpu" {
        "cpu".to_string()
    } else {
        "auto".to_string()
    };
    log::info!("[AI] acceleration preference: {}", app_state.ai_acceleration);
    Ok(())
}

/// Turn paraphrase detection, which expands synonyms, on or off.
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn toggle_paraphrase_detection(
    pipeline_state: State<'_, Mutex<DetectionPipeline>>,
    enabled: bool,
) -> Result<bool, String> {
    let mut pipeline = lock_or_recover(&pipeline_state);
    pipeline.set_use_synonyms(enabled);
    log::info!("[DET] Paraphrase detection (synonyms) set to: {enabled}");
    Ok(enabled)
}

#[derive(Serialize)]
pub struct DetectionStatusResult {
    pub has_direct: bool,
    pub has_semantic: bool,
    pub paraphrase_enabled: bool,
    pub embedder_device: String,
    pub whisper_device: String,
}

#[derive(Serialize)]
pub struct SemanticSearchResult {
    pub verse_ref: String,
    pub verse_text: String,
    pub book_name: String,
    pub book_number: i32,
    pub chapter: i32,
    pub verse: i32,
    pub similarity: f64,
}

/// Search verses by meaning. `translation_id` is the Bible the caller will
/// file the results under. The active one is used when it is missing.
#[tauri::command]
pub fn semantic_search(
    state: State<'_, Mutex<AppState>>,
    pipeline_state: State<'_, Mutex<DetectionPipeline>>,
    query: String,
    limit: Option<usize>,
    translation_id: Option<i64>,
) -> Result<Vec<SemanticSearchResult>, String> {
    let k = limit.unwrap_or(10);

    // Lock the pipeline for vector search. This can be slow when ONNX runs.
    let vector_results = {
        let mut pipeline = lock_or_recover(&pipeline_state);
        if !pipeline.has_semantic() {
            return Err("Semantic search not available. The model or embeddings not loaded".into());
        }
        pipeline.semantic_search(&query, k)
    }; // Pipeline lock dropped

    // Lock AppState only for the DB lookups, which are fast.
    let app_state = lock_or_recover(&state);
    Ok(meaning_hits(&app_state, vector_results, &query, k, translation_id))
}

/// Read the vector hits and add the word hits, all in `translation_id`, or in
/// the active translation when it is missing. A Bible switch during the vector
/// search then never changes which translation the text is in.
fn meaning_hits(
    app_state: &AppState,
    vector_results: Vec<(i64, f64)>,
    query: &str,
    k: usize,
    translation_id: Option<i64>,
) -> Vec<SemanticSearchResult> {
    let Some(ref db) = app_state.bible_db else {
        return Vec::new();
    };
    let translation_id = translation_id.unwrap_or(app_state.active_translation_id);

    let mut results: Vec<SemanticSearchResult> = vector_results
        .into_iter()
        .filter_map(|(verse_id, similarity)| {
            let v = db.get_verse_in(verse_id, translation_id).ok()??;
            Some(SemanticSearchResult {
                verse_ref: format!("{} {}:{}", v.book_name, v.chapter, v.verse),
                verse_text: v.text,
                book_name: v.book_name,
                book_number: v.book_number,
                chapter: v.chapter,
                verse: v.verse,
                similarity,
            })
        })
        .collect();

    // FTS5 BM25 searches every English translation. Hits are shown in the
    // same translation.
    let fts_results = db.search_verses_bm25(query, k).unwrap_or_default();
    let seen: HashSet<(i32, i32, i32)> = results
        .iter()
        .map(|r| (r.book_number, r.chapter, r.verse))
        .collect();

    for (rank, fts) in fts_results.iter().enumerate() {
        if !seen.contains(&(fts.book_number, fts.chapter, fts.verse)) {
            #[expect(clippy::cast_precision_loss, reason = "rank is small")]
            let similarity = FTS5_RANK0_CONFIDENCE - (rank as f64 * FTS5_CONFIDENCE_DECAY);
            if similarity < FTS5_MIN_CONFIDENCE {
                break;
            }
            if let Ok(Some(v)) =
                db.get_verse(translation_id, fts.book_number, fts.chapter, fts.verse)
            {
                results.push(SemanticSearchResult {
                    verse_ref: format!("{} {}:{}", v.book_name, v.chapter, v.verse),
                    verse_text: v.text,
                    book_name: v.book_name,
                    book_number: v.book_number,
                    chapter: v.chapter,
                    verse: v.verse,
                    similarity,
                });
            }
        }
    }

    // Highest similarity first.
    results.sort_by(|a, b| b.similarity.partial_cmp(&a.similarity).unwrap_or(std::cmp::Ordering::Equal));

    results
}

/// Get reading mode status
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn reading_mode_status(
    state: State<'_, Mutex<ReadingMode>>,
) -> Result<ReadingModeStatus, String> {
    let rm = lock_or_recover(&state);
    Ok(ReadingModeStatus {
        active: rm.is_active(),
        current_verse: rm.current_verse(),
    })
}

#[derive(Serialize)]
pub struct ReadingModeStatus {
    pub active: bool,
    pub current_verse: Option<i32>,
}

/// Stop reading mode
#[expect(clippy::unnecessary_wraps, reason = "Tauri command IPC contract returns Result")]
#[tauri::command]
pub fn stop_reading_mode(
    state: State<'_, Mutex<ReadingMode>>,
) -> Result<(), String> {
    let mut rm = lock_or_recover(&state);
    rm.deactivate();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{meaning_hits, result, source_to_string};
    use crate::state::AppState;
    use hark_detection::{Detection, DetectionSource, MergedDetection, VerseRef};

    fn john_3_16() -> MergedDetection {
        MergedDetection {
            detection: Detection {
                verse_ref: VerseRef {
                    book_number: 43,
                    book_name: "John".into(),
                    chapter: 3,
                    verse_start: 16,
                    verse_end: None,
                },
                verse_id: None,
                confidence: 0.95,
                source: DetectionSource::DirectReference,
                transcript_snippet: String::new(),
                detected_at: 0,
                is_chapter_only: false,
            },
            auto_queued: true,
        }
    }

    #[test]
    fn a_result_names_the_translation_its_words_are_in() {
        // Looked up in KJV (1) while the operator has since picked NIV (3).
        let kjv = hark_bible::Verse {
            id: 1,
            translation_id: 1,
            book_number: 43,
            book_name: "John".into(),
            book_abbreviation: "Jn".into(),
            chapter: 3,
            verse: 16,
            text: "For God so loved the world".into(),
        };
        let found = result(&john_3_16(), Some(kjv), 3);
        assert_eq!(found.translation_id, 1);
        assert_eq!(found.verse_text, "For God so loved the world");
        let json = serde_json::to_value(&found).unwrap();
        assert_eq!(json["translation_id"], 1);

        // Nothing found: no words, and the active translation.
        let missing = result(&john_3_16(), None, 3);
        assert_eq!(missing.translation_id, 3);
        assert_eq!(missing.verse_text, "");
    }

    #[test]
    fn source_labels_are_direct_quote_vector() {
        assert_eq!(source_to_string(&DetectionSource::DirectReference), "direct");
        assert_eq!(
            source_to_string(&DetectionSource::QuoteMatch { score: 0.82 }),
            "quote"
        );
        assert_eq!(
            source_to_string(&DetectionSource::Semantic { similarity: 0.7 }),
            "vector"
        );
    }

    #[test]
    fn a_meaning_search_reads_in_the_translation_it_is_given() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let kjv = db.get_verse(1, 43, 3, 16).unwrap().unwrap();
        let mut state = AppState::new();
        state.bible_db = Some(db);
        // The panel searched in NIV, then a Bible switch made KJV active.
        state.active_translation_id = 1;

        let hits = meaning_hits(&state, vec![(kjv.id, 0.9)], "loved", 5, Some(2));
        assert_eq!(hits[0].verse_ref, "John 3:16");
        assert_eq!(hits[0].verse_text, "For God so loved the world (NIV)");

        // With no id given, the active translation is used.
        let hits = meaning_hits(&state, vec![(kjv.id, 0.9)], "loved", 5, None);
        assert_eq!(hits[0].verse_text, "For God so loved the world (KJV)");
    }
}
