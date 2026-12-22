//! Verses found by their words or meaning, in a whole sentence or while it is still being said.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tauri::{AppHandle, Manager, State};

use super::hymns::names_song_only;
use super::session::{emit_if_live, Live};
use crate::state::{lock_or_recover, AppState};

/// Session that last logged a word search failure. There is no path from
/// detection errors to the island, so this is a warn log, once per session.
static LAST_WORD_FAIL_SESSION: AtomicU64 = AtomicU64::new(u64::MAX);

/// True the first time `session` fails, false for the repeats.
fn first_failure_this_session(last: &AtomicU64, session: u64) -> bool {
    last.swap(session, Ordering::Relaxed) != session
}

/// Truncate `s` to at most `max_bytes` without splitting a UTF-8 character.
pub(super) fn truncate_safe(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub(super) type SentQuotes = Arc<Mutex<hark_detection::early::SentQuotes>>;

/// The live word search's rows. A failure is logged, at warn once per session.
fn word_hits(
    db: Option<Arc<hark_bible::BibleDb>>,
    transcript: &str,
    session: u64,
) -> Vec<hark_bible::TieredBm25Result> {
    match db.map(|db| db.search_verses_bm25_live(transcript, 10)) {
        Some(Ok(rows)) => rows,
        Some(Err(e)) if first_failure_this_session(&LAST_WORD_FAIL_SESSION, session) => {
            log::warn!("[DET-SEMANTIC] Word search failed, using vectors only: {e}");
            Vec::new()
        }
        Some(Err(e)) => {
            log::debug!("[DET-SEMANTIC] Word search failed: {e}");
            Vec::new()
        }
        None => Vec::new(),
    }
}

/// Hybrid semantic detection, run once per complete sentence.
///
/// 1. FTS5 phrase and AND tiers only. The OR tier matches almost any sentence,
///    so it's left out of the live path. Manual search still uses it.
/// 2. Vector search when the ONNX model is loaded. Without the model it logs
///    one line and continues with FTS5 alone.
/// 3. `hybrid::combine_semantic` is pure. It dedups, boosts candidates both
///    sources agree on, and derives confidence from the tier or BM25 score.
/// 4. Verses the direct path emitted recently are dropped, since direct wins.
///    The rest go through the same managed `DetectionMerger` the direct path
///    uses, so both share one cooldown and one auto-queue policy.
///
/// Locks are taken one at a time and each is dropped before the next
/// (`AppState`, pipeline, `AppState`, `DirectDetector`, `DetectionMerger`,
/// the sent quotes, `AppState`). They are never nested.
pub(super) fn run_semantic_detection(
    app: &AppHandle,
    live: &Live,
    transcript: &str,
    sent: &Mutex<hark_detection::early::SentQuotes>,
) {
    use hark_detection::{hybrid, DetectionMerger};

    let t0 = std::time::Instant::now();
    log::info!(
        "[DET-SEMANTIC] Running on: {:?}",
        truncate_safe(transcript, 80)
    );

    // Search the quote itself, without a lead-in like "The Bible says,". It
    // needs at least two significant words. A lone number or filler fragment
    // like "43.", "In 21" or "Him 54" (all seen live) matches the FTS5 tiers by
    // accident and floods the UI with junk suggestion cards.
    let Some(said) = hark_detection::quote::search_text(transcript) else {
        log::debug!("[DET-SEMANTIC] Skipping, fewer than 2 significant words");
        return;
    };
    if names_song_only(app, live, transcript, said) {
        log::info!("[DET-SEMANTIC] Skipping, it names a song and no verse says it");
        return;
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "millis fit u64 for centuries"
    )]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut combined = search_quote(app, live, said, now_ms);
    // A story lead-in, as "the jailer asked them, Sirs, what must I do", hides
    // the quote among its own words. Search the quote after it too, about one
    // more vector search, and keep whichever matches better.
    let lead_in = hark_detection::quote::after_lead_in(transcript)
        .filter(|q| *q != said && hybrid::search_after_lead_in(&combined));
    if let Some(quote) = lead_in {
        log::info!(
            "[DET-SEMANTIC] Also searching the quote after a lead-in: {:?}",
            truncate_safe(quote, 80)
        );
        combined = hybrid::keep_better(combined, search_quote(app, live, quote, now_ms));
    }
    if combined.is_empty() {
        log::info!("[DET-SEMANTIC] No candidates");
        return;
    }

    // 4a. Direct wins. Drop verses the direct detector emitted recently.
    drop_direct(app, &mut combined);
    if combined.is_empty() {
        log::info!("[DET-SEMANTIC] All candidates already covered by direct");
        return;
    }

    // 4b. Same managed merger as the direct path, so both share one cooldown and
    //     auto-queue policy and can't both emit the same verse.
    let mut merged = {
        let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
        let mut merger = lock_or_recover(&merger_state);
        merger.merge(vec![], combined)
    };
    // 4c. A verse an early card already showed goes again only when it is
    //     surer now. Checked and noted under one lock, so the early worker
    //     can't send the same verse in between.
    {
        let now = Instant::now();
        let mut sent = lock_or_recover(sent);
        sent.drop_repeats(&mut merged, now);
        for m in &merged {
            sent.note(
                hark_detection::early::verse_key(&m.detection.verse_ref),
                m.detection.confidence,
                now,
            );
        }
    }
    if merged.is_empty() {
        return;
    }

    // 5. Look up verse text and emit. The guards drop before the emit.
    let results = verse_results(app, &merged);
    for r in &results {
        log::info!(
            "[DET-SEMANTIC] Found: {} ({:.0}% {}) auto_q={}",
            r.verse_ref,
            r.confidence * 100.0,
            r.source,
            r.auto_queued
        );
    }
    emit_if_live(app, live, "verse_detections", &results);
    log::info!("[DET-SEMANTIC] Total: {:?}", t0.elapsed());
}

/// Drops verses the direct detector emitted recently. Direct wins.
fn drop_direct(app: &AppHandle, found: &mut Vec<hark_detection::Detection>) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    let detector = lock_or_recover(&detector_state);
    found.retain(|d| {
        !detector.recent_detections().iter().any(|r| {
            r.book_number == d.verse_ref.book_number
                && r.chapter == d.verse_ref.chapter
                && r.verse_start == d.verse_ref.verse_start
        })
    });
}

/// Merged verses with their text, for the frontend.
fn verse_results(
    app: &AppHandle,
    merged: &[hark_detection::MergedDetection],
) -> Vec<crate::commands::detection::DetectionResult> {
    let managed: State<'_, Mutex<AppState>> = app.state();
    let app_state = lock_or_recover(&managed);
    merged
        .iter()
        .map(|m| crate::commands::detection::to_result(&app_state, m))
        .collect()
}

/// Quote cards from the words heard so far, before the sentence ends. Only the
/// FTS5 phrase index is asked, and only a run of words one verse holds counts.
/// An early card is a suggestion, never sure, so it can't join the schedule or
/// reach the room. It takes the same direct-wins filter, merger and session
/// check as the sentence search, which can still make the same verse sure.
pub(super) fn run_early_quotes(
    app: &AppHandle,
    live: &Live,
    text: &str,
    finder: &mut hark_detection::early::EarlyQuotes,
    sent: &Mutex<hark_detection::early::SentQuotes>,
) {
    use hark_detection::{early, DetectionMerger};

    let t0 = Instant::now();
    let db = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        db
    };
    let Some(db) = db else { return };
    let hits = finder.find(text, |run| match db.phrase_verses(run, 2) {
        Ok(verses) => Some(verses),
        Err(e) => {
            log::debug!("[DET-EARLY] Phrase search failed: {e}");
            None
        }
    });
    if hits.is_empty() {
        log::debug!(
            "[DET-EARLY] Nothing in {:?} ({:?})",
            truncate_safe(text, 60),
            t0.elapsed()
        );
        return;
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "millis fit u64 for centuries"
    )]
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut found: Vec<_> = hits
        .iter()
        .map(|h| early::to_detection(h, now_ms))
        .collect();
    drop_direct(app, &mut found);
    // Checked and noted under one lock, so the sentence search can't send the
    // same verse in between.
    {
        let now = Instant::now();
        let mut sent = lock_or_recover(sent);
        found.retain(|d| sent.early_ok(early::verse_key(&d.verse_ref), now));
        for d in &found {
            sent.note(early::verse_key(&d.verse_ref), d.confidence, now);
        }
    }
    if found.is_empty() {
        return;
    }

    let mut merged = {
        let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
        let mut merger = lock_or_recover(&merger_state);
        merger.merge(vec![], found)
    };
    // Never sure, even if the auto-queue line is ever set below an early card.
    for m in &mut merged {
        m.auto_queued = false;
    }
    if merged.is_empty() {
        return;
    }
    let results = verse_results(app, &merged);
    for r in &results {
        log::info!(
            "[DET-EARLY] Found: {} ({:.0}%) from {:?}",
            r.verse_ref,
            r.confidence * 100.0,
            truncate_safe(text, 80)
        );
    }
    emit_if_live(app, live, "verse_detections", &results);
    log::info!("[DET-EARLY] Total: {:?}", t0.elapsed());
}

/// Steps 1 to 3 of [`run_semantic_detection`] for one search text: the FTS5
/// tiers and the vector search, weighed and combined.
fn search_quote(
    app: &AppHandle,
    live: &Live,
    said: &str,
    now_ms: u64,
) -> Vec<hark_detection::Detection> {
    use hark_detection::{hybrid, DetectionPipeline};

    // 1. FTS5 live tiers, about 5-20ms. AppState is held only to clone the
    //    handle, so the query never makes other commands wait on it.
    let fts = {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        word_hits(db, said, live.session)
    };

    // 2. Vector search, 50-400ms when the ONNX model is loaded.
    let hits = {
        let pipeline_state: State<'_, Mutex<DetectionPipeline>> = app.state();
        let mut pipeline = lock_or_recover(&pipeline_state);
        if pipeline.has_semantic() {
            pipeline.detect_semantic_hits(said)
        } else {
            log::info!("[DET-SEMANTIC] No vector model loaded, using FTS5 only");
            hark_detection::VectorHits::default()
        }
    };
    let field = hybrid::VectorField::of(&hits);
    let vector_raw = hits.detections;

    if fts.is_empty() && vector_raw.is_empty() {
        return vec![];
    }

    // 3. Map vector verse_ids to refs so the combiner can dedup by verse. Ids
    //    that don't resolve are dropped, since they can't be shown anyway.
    let vector: Vec<hark_detection::Detection> = if vector_raw.is_empty() {
        vec![]
    } else {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        vector_raw
            .into_iter()
            .filter_map(|mut d| {
                let id = d.verse_id?;
                let v = db.as_ref()?.get_verse_by_id(id).ok().flatten()?;
                d.verse_ref = hark_detection::VerseRef {
                    book_number: v.book_number,
                    book_name: v.book_name,
                    chapter: v.chapter,
                    verse_start: v.verse,
                    verse_end: None,
                };
                hybrid::weigh_vector_hit(&mut d, said, &v.text, &field);
                Some(d)
            })
            .collect()
    };

    let mut combined = hybrid::combine_semantic(said, &fts, vector, now_ms);
    if combined.len() > 1 {
        let managed: State<'_, Mutex<AppState>> = app.state();
        let db = lock_or_recover(&managed).bible_db.clone();
        if let Some(db) = db {
            // The KJV text, which both searches index.
            hybrid::settle_near_tie(&mut combined, said, |r| {
                db.get_verse(1, r.book_number, r.chapter, r.verse_start)
                    .ok()
                    .flatten()
                    .map(|v| v.text)
            });
        }
    }
    combined
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_search_failure_is_reported_once_per_session() {
        let last = AtomicU64::new(u64::MAX);
        assert!(first_failure_this_session(&last, 3));
        assert!(!first_failure_this_session(&last, 3));
        assert!(first_failure_this_session(&last, 4));
    }

    #[test]
    fn an_apostrophe_sentence_finds_a_verse_but_stays_below_auto_queue() {
        let (db, _file) = hark_bible::testing::bible_with_words(&[(1, "KJV")]);
        let rows = word_hits(Some(Arc::new(db)), "It's how God so loved the world", 1);
        assert!(!rows.is_empty(), "a contraction must not hide the verse");
        let said = "It's how God so loved the world";
        let out = hark_detection::hybrid::combine_semantic(said, &rows, vec![], 0);
        assert!(out.iter().all(|d| d.confidence < 0.80), "{out:?}");
    }
}
