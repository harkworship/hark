//! The queue direct detection reads, and letting go of what it held for a slow speaker.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use hark_stt::TranscriptEvent;
use tauri::{AppHandle, Manager, Runtime, State};

use super::direct::emit_direct;
use super::hymns::emit_songs;
use super::reading::check_reading_mode;
use super::session::Live;
use crate::state::lock_or_recover;

/// What the detect worker is asked to do, in the order it was asked.
pub(super) enum Detect {
    Fragment(String),
    /// Let go of what was held for a speaker who trailed off.
    Release,
}

/// How long after speech too short to read the tick lets nothing go. It is the detection
/// crate's `parser::HOLD_LATE`, the longest a hold waits for the next fragment, so a hold made
/// around the short sound has run out by the time the tick asks again. It stays a card.
const UNHEARD_HOLD: std::time::Duration = std::time::Duration::from_secs(20);

/// Whether the tick asks for a release: in a real session, with the room quiet, no short
/// speech dropped lately, and something held. The held check takes locks, so it comes last.
fn release_due(
    acts: bool,
    quiet: &hark_stt::Quiet,
    now: std::time::Instant,
    held: impl FnOnce() -> bool,
) -> bool {
    acts && quiet.is_quiet(now) && !quiet.unheard_within(now, UNHEARD_HOLD) && held()
}

/// Queues a fragment for detection, and says whether it went in. A full queue drops it, and the
/// words it held may have refused a hold, so the room counts as unheard and the tick lets
/// nothing go for a while.
pub(super) fn queue_fragment(
    detect_tx: &tokio::sync::mpsc::Sender<Detect>,
    text: &str,
    quiet: &mut hark_stt::Quiet,
    now: std::time::Instant,
) -> bool {
    let sent = detect_tx
        .try_send(Detect::Fragment(text.to_string()))
        .is_ok();
    if !sent {
        quiet.note(&TranscriptEvent::Unheard, now);
    }
    sent
}

/// The 1 s tick's side of a release: when it is due, asks the detect worker, down the queue the
/// fragments use, so the release is read after every fragment sent before it.
pub(super) fn ask_release(
    acts: bool,
    quiet: &hark_stt::Quiet,
    now: std::time::Instant,
    held: impl FnOnce() -> bool,
    detect_tx: &tokio::sync::mpsc::Sender<Detect>,
) {
    if release_due(acts, quiet, now, held) {
        let _ = detect_tx.try_send(Detect::Release);
    }
}

/// Whether the detector or the song spotter holds something for this session. With nothing
/// held, a tick costs two locks and an Option check each.
pub(super) fn anything_held<R: Runtime>(app: &AppHandle<R>, live: &Live) -> bool {
    use crate::commands::song_detection::SessionSpotter;
    use hark_detection::DirectDetector;

    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    if lock_or_recover(&detector_state).is_holding() {
        return true;
    }
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let held = lock_or_recover(&spotter_state).is_holding(live.session);
    held
}

/// What `held` lets go of, or nothing once the session has stopped.
fn let_go<T>(active: &AtomicBool, held: impl FnOnce() -> Vec<T>) -> Vec<T> {
    if active.load(Ordering::SeqCst) {
        held()
    } else {
        Vec::new()
    }
}

/// Let go of an item held for a speaker who trailed off, once the hold window has passed with
/// no new fragment. It runs on the detect worker, after every fragment queued before it, and
/// goes out through the same emit path a fragment uses.
pub(super) fn release_held<R: Runtime>(app: &AppHandle<R>, live: &Live) {
    use crate::commands::song_detection::SessionSpotter;
    use hark_detection::DirectDetector;

    let now = std::time::Instant::now();
    let t0 = now;
    let detector_state: State<'_, Mutex<DirectDetector>> = app.state();
    let mut detector = lock_or_recover(&detector_state);
    // Checked under the lock, as a fragment's detection is, so a release from a stopped
    // session can't land in the next one.
    let found = let_go(&live.active, || detector.release_held(now));
    drop(detector);
    let spotter_state: State<'_, Mutex<SessionSpotter>> = app.state();
    let mut spotter = lock_or_recover(&spotter_state);
    let songs = let_go(&live.active, || spotter.release_held(live.session, now));
    let named = spotter.named_hymnal();
    drop(spotter);
    if found.is_empty() && songs.is_empty() {
        return;
    }
    // A sure whole chapter that waited for its verse starts reading mode as it would have
    // when said.
    let reads = found
        .iter()
        .any(|found| found.is_chapter_only && found.confidence >= 0.90);
    let sent = emit_direct(app, live, found, "", t0);
    emit_songs(app, live, &songs, named.as_ref(), "", t0);
    if sent && reads {
        check_reading_mode(app, live, "", true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    // ── The quiet tick ───────────────────────────────────────────────────────

    fn heard(text: &str) -> TranscriptEvent {
        TranscriptEvent::Final {
            transcript: text.into(),
            words: vec![],
            confidence: 0.9,
            speech_final: true,
        }
    }

    fn partial() -> TranscriptEvent {
        TranscriptEvent::Partial {
            transcript: "we are".into(),
            words: vec![],
        }
    }

    /// Plays provider events and the 1 s tick the way the event task does, with the real
    /// detector behind the same queue. Gives each auto-queue and when it went out, in ms.
    fn play(steps: &[(u64, TranscriptEvent)], until_ms: u64) -> Vec<(u64, String)> {
        use hark_detection::{DetectionMerger, DirectDetector};

        let t0 = std::time::Instant::now();
        let mut detector = DirectDetector::new();
        let mut merger = DetectionMerger::new();
        merger.set_cooldown_ms(0);
        let mut quiet = hark_stt::Quiet::default();
        // The same queue the worker reads, and the same tick call.
        let (queue, mut worker) = tokio::sync::mpsc::channel::<Detect>(16);
        let mut autos = Vec::new();
        for ms in (0..=until_ms).step_by(100) {
            let now = t0 + Duration::from_millis(ms);
            for (_, event) in steps.iter().filter(|(at, _)| *at == ms) {
                quiet.note(event, now);
                if let TranscriptEvent::Final { transcript, .. } = event {
                    queue
                        .try_send(Detect::Fragment(transcript.clone()))
                        .unwrap();
                }
            }
            let holding = detector.is_holding();
            if ms % 1000 == 0 {
                ask_release(true, &quiet, now, || holding, &queue);
            }
            while let Ok(item) = worker.try_recv() {
                let found = match item {
                    Detect::Fragment(text) => detector.detect_at(&text, now),
                    Detect::Release => detector.release_held(now),
                };
                for merged in merger
                    .merge(found, vec![])
                    .into_iter()
                    .filter(|m| m.auto_queued)
                {
                    let verse = &merged.detection.verse_ref;
                    let (book, chapter) = (&verse.book_name, verse.chapter);
                    let said = format!("{book} {chapter}:{}", verse.verse_start);
                    autos.push((ms, said));
                }
            }
        }
        autos
    }

    /// Whisper's events for one decoded chunk: it is announced when the VAD cuts it at `cut`,
    /// and its text comes back at `back`, both in ms from the start.
    fn whisper_chunk(cut: u64, back: u64, text: &str) -> Vec<(u64, TranscriptEvent)> {
        vec![
            (cut, TranscriptEvent::Transcribing),
            (back, heard(text)),
            (back, TranscriptEvent::Transcribed),
        ]
    }

    /// The last chunk of a speech that ended at `end`. Real Whisper sends `UtteranceEnd` after
    /// the decode, once the text and `Transcribed` are out.
    fn whisper_speech(end: u64, back: u64, text: &str) -> Vec<(u64, TranscriptEvent)> {
        let mut events = whisper_chunk(end, back, text);
        events.push((back, TranscriptEvent::UtteranceEnd));
        events
    }

    #[test]
    fn a_stopped_session_lets_nothing_go() {
        let t0 = std::time::Instant::now();
        let mut detector = hark_detection::DirectDetector::new();
        detector.detect_at("Turn to John 3:16, church,", t0);
        assert!(detector.is_holding());
        let later = t0 + Duration::from_secs(10);
        let active = AtomicBool::new(false);
        assert!(let_go(&active, || detector.release_held(later)).is_empty());
        assert!(detector.is_holding(), "nothing was taken from the detector");
        active.store(true, Ordering::SeqCst);
        assert_eq!(let_go(&active, || detector.release_held(later)).len(), 1);
    }

    #[test]
    fn whisper_continuous_speech_keeps_the_card_until_the_next_final_lands() {
        // The first Final lands at 2 s, and the speaker never pauses, so there is no utterance
        // end in between. The next 5.2 s chunk fills at 6.3 s. On a slow laptop its Final comes
        // at 13.5 s, after the 12 s tick that would release.
        let mut steps = vec![(0, TranscriptEvent::SpeechStarted)];
        steps.extend(whisper_chunk(1_000, 2_000, "Turn to John 3:16, church,"));
        steps.push((1_100, TranscriptEvent::SpeechStarted));
        let next = "we are not reading it now, first let me tell you a story";
        steps.extend(whisper_chunk(6_300, 13_500, next));
        assert_eq!(play(&steps, 20_000), vec![]);
    }

    #[test]
    fn deepgram_continuous_speech_keeps_the_card_until_the_next_final_lands() {
        let mut steps = vec![(0, TranscriptEvent::SpeechStarted)];
        steps.push((2_000, heard("Turn to John 3:16, church,")));
        // Partials keep coming while the speaker goes on, with no utterance end.
        steps.extend((3..=13).map(|s| (s * 1_000, partial())));
        steps.push((
            13_500,
            heard("we are not reading it now, first let me tell you a story"),
        ));
        steps.push((14_500, TranscriptEvent::UtteranceEnd));
        assert_eq!(play(&steps, 20_000), vec![]);
    }

    #[test]
    fn a_transcription_still_running_at_the_tick_holds_the_release() {
        // "sorry, Romans 8:38" ended at 9 s, and its text comes back at 11.2 s.
        let mut steps = whisper_speech(500, 1_000, "Turn to Romans 8:28,");
        steps.extend(whisper_speech(9_000, 11_200, "sorry, Romans 8:38"));
        let autos = play(&steps, 20_000);
        assert!(
            !autos.iter().any(|(_, said)| said == "Romans 8:28"),
            "{autos:?}"
        );
    }

    /// Whisper's events for speech too short to read, ending at `end` ms.
    fn short_speech(end: u64) -> Vec<(u64, TranscriptEvent)> {
        vec![
            (end, TranscriptEvent::Unheard),
            (end, TranscriptEvent::UtteranceEnd),
        ]
    }

    #[test]
    fn short_unheard_speech_after_a_hold_keeps_it_a_card() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.extend(short_speech(2_000));
        assert_eq!(play(&steps, 30_000), vec![]);
    }

    #[test]
    fn a_hold_over_a_short_sound_is_never_released_by_time() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.extend(short_speech(1_500));
        // The tick is due again once the unheard window is over, but the hold has run out.
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::Unheard, std::time::Instant::now());
        let t0 = std::time::Instant::now();
        assert!(!release_due(
            true,
            &quiet,
            t0 + Duration::from_secs(10),
            || true
        ));
        assert!(release_due(
            true,
            &quiet,
            t0 + Duration::from_secs(22),
            || true
        ));
        assert_eq!(play(&steps, 22_000), vec![]);
        assert_eq!(play(&steps, 60_000), vec![]);
    }

    #[test]
    fn a_fragment_dropped_by_a_full_queue_keeps_the_hold_a_card() {
        let (queue, mut worker) = tokio::sync::mpsc::channel::<Detect>(1);
        let mut quiet = hark_stt::Quiet::default();
        let t0 = std::time::Instant::now();
        let later = t0 + Duration::from_secs(10);
        assert!(queue_fragment(&queue, "Turn to John 3:16,", &mut quiet, t0));
        assert!(!quiet.unheard_within(t0, UNHEARD_HOLD));
        // The worker is behind, so "no, not 3:16" is dropped. It may have refused the hold.
        assert!(!queue_fragment(&queue, "no, not 3:16", &mut quiet, t0));
        assert!(quiet.unheard_within(later, UNHEARD_HOLD));
        assert!(!release_due(true, &quiet, later, || true));
        // The hold has run out by the time the window is over.
        assert!(release_due(
            true,
            &quiet,
            t0 + Duration::from_secs(40),
            || true
        ));
        assert!(matches!(worker.try_recv(), Ok(Detect::Fragment(_))));
    }

    #[test]
    fn without_unheard_speech_the_same_hold_still_releases() {
        let mut steps = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        steps.push((2_000, TranscriptEvent::UtteranceEnd));
        let autos = play(&steps, 30_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
    }

    #[test]
    fn unheard_speech_from_before_the_hold_window_does_not_stop_the_release() {
        let mut steps = short_speech(0);
        steps.extend(whisper_speech(25_500, 26_000, "Turn to John 3:16, church,"));
        let autos = play(&steps, 60_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
    }

    #[test]
    fn a_quiet_room_releases_about_ten_seconds_after_the_hold() {
        let whisper = whisper_speech(500, 1_000, "Turn to John 3:16, church,");
        let deepgram = vec![
            (0, TranscriptEvent::SpeechStarted),
            (1_000, heard("Turn to John 3:16, church,")),
            (2_000, TranscriptEvent::UtteranceEnd),
        ];
        for steps in [whisper, deepgram] {
            let autos = play(&steps, 20_000);
            assert_eq!(autos.len(), 1, "{autos:?}");
            let (at, said) = &autos[0];
            assert_eq!(said, "John 3:16");
            assert!((11_000..=13_000).contains(at), "released at {at} ms");
        }
    }

    #[test]
    fn speech_after_the_hold_keeps_it_a_card_until_the_room_is_quiet_again() {
        let steps = vec![
            (1_000, heard("Turn to John 3:16, church,")),
            (2_000, TranscriptEvent::UtteranceEnd),
            // The speaker starts again at 9 s and stops at 14 s with no words heard.
            (9_000, TranscriptEvent::SpeechStarted),
            (14_000, TranscriptEvent::UtteranceEnd),
        ];
        let autos = play(&steps, 40_000);
        assert_eq!(autos.len(), 1, "{autos:?}");
        assert!(
            autos[0].0 >= 16_000,
            "released at {} ms, mid-speech",
            autos[0].0
        );
        // Speech that never ends keeps it a card past the late limit.
        let autos = play(&steps[..3], 40_000);
        assert!(autos.is_empty(), "{autos:?}");
    }

    #[test]
    fn the_tick_asks_for_a_release_only_in_a_real_quiet_session_with_something_held() {
        let t0 = std::time::Instant::now();
        let later = t0 + Duration::from_secs(30);
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::UtteranceEnd, t0);
        assert!(release_due(true, &quiet, later, || true));
        // A Test mic acts on nothing.
        assert!(!release_due(false, &quiet, later, || true));
        // With nothing held there is nothing to ask for.
        assert!(!release_due(true, &quiet, later, || false));
        // The held check takes locks, so it is not made while the room is loud.
        quiet.note(&TranscriptEvent::SpeechStarted, later);
        assert!(!release_due(true, &quiet, later, || panic!(
            "locked while speech goes on"
        )));
    }

    #[test]
    fn a_due_tick_queues_its_release_behind_the_fragments_already_waiting() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Detect>(16);
        tx.try_send(Detect::Fragment("one".into())).unwrap();
        tx.try_send(Detect::Fragment("two".into())).unwrap();
        let t0 = std::time::Instant::now();
        let mut quiet = hark_stt::Quiet::default();
        quiet.note(&TranscriptEvent::UtteranceEnd, t0);
        let later = t0 + Duration::from_secs(30);
        ask_release(true, &quiet, later, || true, &tx);
        assert!(matches!(rx.try_recv(), Ok(Detect::Fragment(text)) if text == "one"));
        assert!(matches!(rx.try_recv(), Ok(Detect::Fragment(text)) if text == "two"));
        assert!(matches!(rx.try_recv(), Ok(Detect::Release)));
        // Not due: nothing is queued at all.
        ask_release(true, &quiet, later, || false, &tx);
        ask_release(false, &quiet, later, || true, &tx);
        assert!(rx.try_recv().is_err());
    }
}
