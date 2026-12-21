#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use hark_bible::BibleDb;
use hark_detection::{DetectionPipeline, MergedDetection, ReadingMode};

use crate::state::{lock_or_recover, AppState};

use super::latest_only::LatestOnly;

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
    /// The last verse of a range, clamped to the chapter. Absent for one verse.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verse_end: Option<i32>,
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
    // A range said past the end of the chapter stops at its last verse.
    let end = range_end(merged).map(|end| {
        let last = resolved.as_ref().zip(state.bible_db.as_ref()).and_then(|(v, db)| {
            db.get_verse_range(v.translation_id, v.book_number, v.chapter, v.verse, end)
                .ok()?
                .last()
                .map(|last| last.verse)
        });
        last.unwrap_or(end)
    });

    result(merged, resolved, end, state.active_translation_id)
}

/// The end of a range the detection names, or None for one verse or a chapter.
pub(crate) fn range_end(merged: &MergedDetection) -> Option<i32> {
    let vr = &merged.detection.verse_ref;
    if merged.detection.is_chapter_only {
        return None;
    }
    vr.verse_end.filter(|&end| end > vr.verse_start)
}

/// "Romans 8:1–11", "John 3:16", or "Psalms 23" for a chapter, as the rest of
/// the app writes references.
pub(crate) fn reference_label(book: &str, chapter: i32, verse: i32, end: Option<i32>, chapter_only: bool) -> String {
    match end {
        _ if chapter_only => format!("{book} {chapter}"),
        Some(end) if end > verse => format!("{book} {chapter}:{verse}\u{2013}{end}"),
        _ => format!("{book} {chapter}:{verse}"),
    }
}

/// Build the result from the verse the database found, if any. Without one
/// the text is empty and it names the active translation.
fn result(
    merged: &MergedDetection,
    resolved: Option<hark_bible::Verse>,
    end: Option<i32>,
    active_translation_id: i64,
) -> DetectionResult {
    let vr = &merged.detection.verse_ref;
    let (verse_text, book_name, book_number, chapter, verse, translation_id) = match resolved {
        Some(v) => (v.text, v.book_name, v.book_number, v.chapter, v.verse, v.translation_id),
        None => {
            let name = vr.book_name.clone();
            (String::new(), name, vr.book_number, vr.chapter, vr.verse_start, active_translation_id)
        }
    };
    let chapter_only = merged.detection.is_chapter_only;
    let verse_end = end.filter(|&end| end > verse && !chapter_only);
    let reference = reference_label(&book_name, chapter, verse, verse_end, chapter_only);

    DetectionResult {
        verse_ref: reference,
        verse_text,
        book_name,
        book_number,
        chapter,
        verse,
        verse_end,
        confidence: merged.detection.confidence,
        source: source_to_string(&merged.detection.source),
        auto_queued: merged.auto_queued,
        transcript_snippet: merged.detection.transcript_snippet.clone(),
        is_chapter_only: chapter_only,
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

/// What a search by meaning sends back. `words_failed` is set when the word
/// search errored and only the vector hits are here, so the finder can say the
/// list may be missing verses instead of passing it off as complete.
#[derive(Serialize)]
pub struct MeaningReply {
    pub hits: Vec<SemanticSearchResult>,
    pub words_failed: bool,
}

/// The worker that runs search by meaning. Embedding the query, the vector
/// scan and BM25 can take a while, so they run off the main thread, and a
/// newer query replaces one still waiting.
pub struct MeaningSearch(LatestOnly);

impl MeaningSearch {
    pub fn new() -> Self {
        Self(LatestOnly::new("meaning-search"))
    }
}

/// Search verses by meaning. The reply is an error when a newer search
/// superseded this one, which the finder drops anyway. `translation_id` is the
/// Bible the caller will file the results under. The active one is used when it
/// is missing.
#[tauri::command]
pub async fn semantic_search(
    app: AppHandle,
    worker: State<'_, MeaningSearch>,
    query: String,
    limit: Option<usize>,
    translation_id: Option<i64>,
) -> Result<MeaningReply, String> {
    let k = limit.unwrap_or(10);
    worker
        .0
        .submit(move || {
            search_by_meaning(&app.state(), &app.state(), &query, k, translation_id)
        })
        .await
        .unwrap_or_else(|| Err("A newer search replaced this one".into()))
}

fn search_by_meaning(
    state: &Mutex<AppState>,
    pipeline_state: &Mutex<DetectionPipeline>,
    query: &str,
    k: usize,
    translation_id: Option<i64>,
) -> Result<MeaningReply, String> {
    // Lock the pipeline for vector search. This can be slow when ONNX runs.
    let vector_results = {
        let mut pipeline = lock_or_recover(pipeline_state);
        if !pipeline.has_semantic() {
            return Err("Semantic search not available. The model or embeddings not loaded".into());
        }
        pipeline.semantic_search(query, k)
    }; // Pipeline lock dropped

    meaning_hits(state, vector_results, query, k, translation_id)
}

/// Read the vector hits and add the word hits. `AppState` is locked only to
/// reach the database, so the BM25 scan never blocks a Bible switch.
fn meaning_hits(
    state: &Mutex<AppState>,
    vector_results: Vec<(i64, f64)>,
    query: &str,
    k: usize,
    translation_id: Option<i64>,
) -> Result<MeaningReply, String> {
    let (db, translation_id) = reach_bible(state, translation_id)?;
    rank_meaning_hits(&db, vector_results, query, k, translation_id)
}

/// The database and the translation to read in.
fn reach_bible(
    state: &Mutex<AppState>,
    translation_id: Option<i64>,
) -> Result<(Arc<BibleDb>, i64), String> {
    let app_state = lock_or_recover(state);
    let db = app_state
        .bible_db
        .clone()
        .ok_or_else(|| "Bible database not loaded".to_string())?;
    Ok((db, translation_id.unwrap_or(app_state.active_translation_id)))
}

/// Read the vector hits in the translation asked for and add the BM25 word hits.
/// If the word search fails, the vector hits still go back with `words_failed`
/// set. With none of those, the failure is the answer, so the finder says the
/// search failed and not "Nothing found".
fn rank_meaning_hits(
    db: &BibleDb,
    vector_results: Vec<(i64, f64)>,
    query: &str,
    k: usize,
    translation_id: i64,
) -> Result<MeaningReply, String> {
    // The embeddings cover one translation. Each hit is read again in the
    // translation asked for, and a verse that translation lacks is dropped.
    let mut results: Vec<SemanticSearchResult> = vector_results
        .into_iter()
        .filter_map(|(verse_id, similarity)| {
            let v = db.same_verse_in(verse_id, translation_id).ok()??;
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
    // translation asked for.
    let mut words_failed = false;
    let fts_results = match db.search_verses_bm25(query, k) {
        Ok(found) => found,
        Err(e) => {
            log::warn!("word search failed for {query:?}: {e}");
            if results.is_empty() {
                return Err(format!("Word search failed: {e}"));
            }
            words_failed = true;
            Vec::new()
        }
    };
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

    Ok(MeaningReply { hits: results, words_failed })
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
    use super::*;
    use hark_detection::DetectionSource;
    use std::sync::mpsc;
    use std::time::Duration;
    use hark_detection::{Detection, MergedDetection, VerseRef};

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
        let found = result(&john_3_16(), Some(kjv), None, 3);
        assert_eq!(found.translation_id, 1);
        assert_eq!(found.verse_text, "For God so loved the world");
        let json = serde_json::to_value(&found).unwrap();
        assert_eq!(json["translation_id"], 1);

        // Nothing found: no words, and the active translation.
        let missing = result(&john_3_16(), None, None, 3);
        assert_eq!(missing.translation_id, 3);
        assert_eq!(missing.verse_text, "");
    }

    fn heard(book: i32, name: &str, chapter: i32, start: i32, end: Option<i32>, chapter_only: bool) -> MergedDetection {
        let mut merged = john_3_16();
        merged.detection.verse_ref = VerseRef {
            book_number: book,
            book_name: name.into(),
            chapter,
            verse_start: start,
            verse_end: end,
        };
        merged.detection.is_chapter_only = chapter_only;
        merged
    }

    #[test]
    fn a_range_carries_its_end_and_reads_as_a_passage() {
        let romans = heard(45, "Romans", 8, 1, Some(11), false);
        let found = result(&romans, None, range_end(&romans), 1);
        assert_eq!(found.verse_ref, "Romans 8:1\u{2013}11");
        assert_eq!((found.verse, found.verse_end), (1, Some(11)));
        let json = serde_json::to_value(&found).unwrap();
        assert_eq!(json["verse_end"], 11);

        // One verse has no end, and the field is left out.
        let one = result(&john_3_16(), None, range_end(&john_3_16()), 1);
        assert_eq!(one.verse_ref, "John 3:16");
        assert_eq!(one.verse_end, None);
        assert!(serde_json::to_value(&one).unwrap().get("verse_end").is_none());

        // An end at or before the start is one verse.
        let same = heard(45, "Romans", 8, 28, Some(28), false);
        assert_eq!(range_end(&same), None);
        assert_eq!(result(&same, None, range_end(&same), 1).verse_ref, "Romans 8:28");
    }

    #[test]
    fn a_chapter_reads_as_the_chapter_with_no_end() {
        let psalm = heard(19, "Psalms", 23, 1, Some(6), true);
        assert_eq!(range_end(&psalm), None);
        let found = result(&psalm, None, Some(6), 1);
        assert_eq!(found.verse_ref, "Psalms 23");
        assert_eq!((found.verse, found.verse_end), (1, None));
        assert!(found.is_chapter_only);
    }

    #[test]
    fn a_range_past_the_chapter_stops_at_its_last_verse() {
        let (db, file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        hark_bible::testing::add_john_verse(&file, 1, 3, 17, "For God sent not his Son");
        let mut state = AppState::new();
        state.bible_db = Some(Arc::new(db));
        state.active_translation_id = 1;
        // This John 3 ends at verse 17.
        let found = to_result(&state, &heard(43, "John", 3, 16, Some(40), false));
        assert_eq!(found.verse_ref, "John 3:16\u{2013}17");
        assert_eq!(found.verse_end, Some(17));
        // Clamped down to the start, it is one verse.
        let found = to_result(&state, &heard(43, "John", 3, 17, Some(40), false));
        assert_eq!(found.verse_ref, "John 3:17");
        assert_eq!(found.verse_end, None);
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
    fn a_meaning_search_reads_the_bible_without_holding_app_state() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let kjv = db.get_verse(1, 43, 3, 16).unwrap().unwrap();
        let db = Arc::new(db);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::clone(&db));

        // The database is busy, so the search stalls in the middle of reading it.
        let scan = db.hold_connection();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn({
            let state = Arc::clone(&state);
            move || {
                let _ = tx.send(meaning_hits(&state, vec![(kjv.id, 0.9)], "loved", 5, Some(2)));
            }
        });
        std::thread::sleep(Duration::from_millis(100));
        // A Bible switch heard now gets AppState at once.
        state.try_lock().expect("AppState is free while the search reads").active_translation_id = 2;
        drop(scan);
        let hits = rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap().hits;
        assert_eq!(hits[0].verse_ref, "John 3:16");
        assert_eq!(hits[0].verse_text, "For God so loved the world (NIV)");

        // With no id given, the active translation is used.
        let hits = meaning_hits(&state, vec![(kjv.id, 0.9)], "loved", 5, None).unwrap().hits;
        assert_eq!(hits[0].verse_text, "For God so loved the world (NIV)");
    }

    #[test]
    fn a_failed_word_search_is_flagged_when_vector_hits_still_come_back() {
        // The fixture has no word index, so the word search errors.
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let kjv = db.get_verse(1, 43, 3, 16).unwrap().unwrap();
        let reply = rank_meaning_hits(&db, vec![(kjv.id, 0.9)], "loved", 5, 1).unwrap();
        assert_eq!(reply.hits.len(), 1);
        assert!(reply.words_failed);
        let json = serde_json::to_value(&reply).unwrap();
        assert_eq!(json["words_failed"], true);

        // With nothing else to show, the failure is the answer.
        let err = rank_meaning_hits(&db, vec![], "loved", 5, 1).err().expect("an error");
        assert!(err.starts_with("Word search failed"), "{err}");
    }
}
