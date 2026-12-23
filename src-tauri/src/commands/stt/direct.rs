//! References said out loud, such as "John chapter three verse sixteen".

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, TryLockError};

use tauri::{AppHandle, Manager, State};

use super::meaning::truncate_safe;
use super::session::{emit_if_live, Live};
use crate::state::{lock_or_recover, AppState};

/// Running counts of `AppState` lock contention on the direct-detection
/// path. Direct detection runs inside `spawn_blocking` on every Final
/// fragment, so a high contended count means workers are stalling.
static DIRECT_LOCK_OK: AtomicU64 = AtomicU64::new(0);
static DIRECT_LOCK_CONTENDED: AtomicU64 = AtomicU64::new(0);

/// Run direct (regex and pattern) detection only. It's fast and skips ONNX.
/// `DirectDetector` and `DetectionMerger` have their own mutexes, so this never
/// waits on the semantic worker, and cooldown state carries across calls.
/// Returns true if any result had confidence of 0.90 or more.
pub(super) fn run_direct_detection(app: &AppHandle, live: &Live, transcript: &str) -> bool {
    use hark_detection::DirectDetector;

    let t0 = std::time::Instant::now();
    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    // lock_or_recover, so one panicked worker can't disable detection for good.
    let mut detector = lock_or_recover(&detector_state);
    // Checked under the lock: a run from a stopped session that gets here after
    // the next start's reset() must not arm a hold in the new session.
    if !live.active.load(Ordering::SeqCst) {
        return false;
    }
    let direct_results = detector.detect(transcript);
    drop(detector); // Release immediately
    emit_direct(app, live, direct_results, transcript, t0)
}

/// Merge, look up and emit direct detections. Fragments and the hold-release
/// tick both come through here, so a release takes the same take path.
#[expect(
    clippy::similar_names,
    reason = "merger and merged are naturally named"
)]
pub(super) fn emit_direct(
    app: &AppHandle,
    live: &Live,
    direct_results: Vec<hark_detection::Detection>,
    transcript: &str,
    t0: std::time::Instant,
) -> bool {
    use hark_detection::DetectionMerger;

    if direct_results.is_empty() {
        return false;
    }

    let has_high_confidence = direct_results.iter().any(|d| d.confidence >= 0.90);

    // The managed merger keeps cooldown state across calls. That stops duplicate
    // emissions when detection runs on both partials and finals.
    let merger_state: State<'_, Mutex<DetectionMerger>> = app.state();
    let mut merger = lock_or_recover(&merger_state);
    let merged = merger.merge(direct_results, vec![]);
    drop(merger);
    if merged.is_empty() {
        return false;
    }

    // Look up verse text. AppState is held only for the DB lookup.
    let app_managed: State<'_, Mutex<AppState>> = app.state();
    let app_state = match app_managed.try_lock() {
        Ok(guard) => Some(guard),
        // Poisoned only means a worker panicked while holding it. Recover.
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    };
    let Some(app_state) = app_state else {
        let bad = DIRECT_LOCK_CONTENDED.fetch_add(1, Ordering::Relaxed) + 1;
        let good = DIRECT_LOCK_OK.load(Ordering::Relaxed);
        log::warn!(
            "[DET-DIRECT] AppState try_lock FAILED (contention) ok={good} contended={bad}, emitting without verse text"
        );
        // AppState is busy, so emit the results without verse text.
        let results: Vec<crate::commands::detection::DetectionResult> = merged
            .iter()
            .map(|m| {
                let vr = &m.detection.verse_ref;
                let verse_end = crate::commands::detection::range_end(m);
                crate::commands::detection::DetectionResult {
                    verse_ref: crate::commands::detection::reference_label(
                        &vr.book_name,
                        vr.chapter,
                        vr.verse_start,
                        verse_end,
                        m.detection.is_chapter_only,
                    ),
                    verse_text: String::new(),
                    book_name: vr.book_name.clone(),
                    book_number: vr.book_number,
                    chapter: vr.chapter,
                    verse: vr.verse_start,
                    verse_end,
                    confidence: m.detection.confidence,
                    source: "direct".to_string(),
                    auto_queued: m.auto_queued,
                    transcript_snippet: m.detection.transcript_snippet.clone(),
                    is_chapter_only: m.detection.is_chapter_only,
                    // No words, so no translation either.
                    translation_id: 0,
                }
            })
            .collect();
        for r in &results {
            log::info!(
                "[DET-DIRECT] Found: {} ({:.0}%) (no DB)",
                r.verse_ref,
                r.confidence * 100.0
            );
        }
        emit_if_live(app, live, "verse_detections", &results);
        return has_high_confidence;
    };
    let ok = DIRECT_LOCK_OK.fetch_add(1, Ordering::Relaxed) + 1;
    if ok.is_multiple_of(50) {
        let bad = DIRECT_LOCK_CONTENDED.load(Ordering::Relaxed);
        log::info!("[DET-DIRECT] AppState lock stats ok={ok} contended={bad}");
    }
    let results: Vec<crate::commands::detection::DetectionResult> = merged
        .iter()
        .map(|m| crate::commands::detection::to_result(&app_state, m))
        .collect();

    for r in &results {
        log::info!(
            "[DET-DIRECT] Found: {} ({:.0}%)",
            r.verse_ref,
            r.confidence * 100.0
        );
    }
    drop(app_state);
    emit_if_live(app, live, "verse_detections", &results);
    log::debug!(
        "[DET-DIRECT] Detection took {:?} for {:?}",
        t0.elapsed(),
        truncate_safe(transcript, 50)
    );
    has_high_confidence
}
