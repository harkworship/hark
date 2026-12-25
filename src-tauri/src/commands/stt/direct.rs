//! References said out loud, such as "John chapter three verse sixteen".

use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, State};

use super::meaning::truncate_safe;
use super::session::{emit_if_live, Live};
use crate::commands::detection::verse_results;
use crate::state::{lock_or_recover, AppState};

/// Run direct (regex and pattern) detection only. It's fast and skips ONNX.
/// `DirectDetector` and `DetectionMerger` have their own mutexes, so this never
/// waits on the semantic worker, and cooldown state carries across calls.
/// Returns true if any result had confidence of 0.90 or more.
pub(super) fn run_direct_detection<R: Runtime>(app: &AppHandle<R>, live: &Live, transcript: &str) -> bool {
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
pub(super) fn emit_direct<R: Runtime>(
    app: &AppHandle<R>,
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

    let app_state: State<'_, Mutex<AppState>> = app.state();
    let results = verse_results(&app_state, &merged);
    for r in &results {
        log::info!(
            "[DET-DIRECT] Found: {} ({:.0}%)",
            r.verse_ref,
            r.confidence * 100.0
        );
    }
    emit_if_live(app, live, "verse_detections", &results);
    log::debug!(
        "[DET-DIRECT] Detection took {:?} for {:?}",
        t0.elapsed(),
        truncate_safe(transcript, 50)
    );
    has_high_confidence
}
