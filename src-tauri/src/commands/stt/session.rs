//! Which listening session is running, and who may start, stop or speak for it.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use hark_stt::TranscriptEvent;
use tauri::{AppHandle, Emitter, Runtime};

use crate::state::{ActiveTranslation, AppState};

/// A session reserved by `start_transcription` but not yet running. Dropping
/// it without [`Reservation::keep`] clears the session's flags, so a failed
/// setup does not leave Hark looking busy.
pub(super) struct Reservation {
    stt: Arc<AtomicBool>,
    audio: Arc<AtomicBool>,
    kept: bool,
}

impl Reservation {
    pub(super) fn new(stt: &Arc<AtomicBool>, audio: &Arc<AtomicBool>) -> Self {
        Self {
            stt: stt.clone(),
            audio: audio.clone(),
            kept: false,
        }
    }

    pub(super) fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if !self.kept {
            self.stt.store(false, Ordering::SeqCst);
            self.audio.store(false, Ordering::SeqCst);
        }
    }
}

/// Claim the pipeline for `session`, under the state lock. Fails when it is
/// already running, or when the frontend stopped this session before its
/// start got here. Returns the session's running flags, which start out true.
///
/// Each session gets its own flags, so tasks still winding down from the last
/// session cannot stop this one. They start out true, which reserves the
/// session: a second start sees it running, and a stop during setup reaches it.
pub(super) fn reserve_session(
    app_state: &mut AppState,
    session: u64,
) -> Result<(Arc<AtomicBool>, Arc<AtomicBool>), String> {
    // The frontend numbers sessions in order, so a stop for a session also
    // covers every start sent before it.
    if session <= app_state.stt_stopped_through {
        return Err(STOPPED_WHILE_STARTING.into());
    }
    if app_state.stt_active.load(Ordering::Relaxed) {
        return Err("Transcription is already running".into());
    }
    app_state.stt_active = Arc::new(AtomicBool::new(true));
    app_state.audio_active = Arc::new(AtomicBool::new(true));
    app_state.stt_session = session;
    Ok((app_state.stt_active.clone(), app_state.audio_active.clone()))
}

pub(super) const STOPPED_WHILE_STARTING: &str = "Transcription was stopped while starting";

/// Stop a session, under the state lock, and reply with the active
/// translation.
///
/// With `session`, the stop covers every session up to that id: a start that
/// has not reached the backend yet is refused when it arrives, and a running
/// one stops. A stop for a session older than the running one arrived late and
/// leaves the newer one running. Without `session`, as at boot, whatever runs
/// stops and the stop record is cleared, because a reloaded webview numbers its
/// sessions from 1 again.
///
/// A stop never fails. One with nothing to stop is not an error, and the reply
/// still brings the translation: a voice command from the stopped session may
/// have switched it just before, and its event may reach the webview only after
/// the webview moved on to the next session, which drops it. The flags are
/// cleared under the state lock, which [`super::translation::switch_translation`] also takes, so no
/// command from this session can switch after this. A session that already
/// ended on its own replies the same way: the webview dropped its `stt_ended`
/// when this stop began, so this reply is the only one that brings the
/// translation.
pub(super) fn stop_session(app_state: &mut AppState, session: Option<u64>) -> ActiveTranslation {
    request_stop(app_state, session);
    app_state.active_translation()
}

/// Clear the stop flags, and return whether a running session was stopped.
fn request_stop(app_state: &mut AppState, session: Option<u64>) -> bool {
    let running = app_state.stt_active.load(Ordering::Relaxed);
    let stops_running = if let Some(session) = session {
        app_state.stt_stopped_through = app_state.stt_stopped_through.max(session);
        running && app_state.stt_session <= session
    } else {
        app_state.stt_stopped_through = 0;
        running
    };
    if stops_running {
        // Clearing these flags makes the background threads and tasks exit.
        app_state.stt_active.store(false, Ordering::SeqCst);
        app_state.audio_active.store(false, Ordering::SeqCst);
    }
    stops_running
}

/// The session a detection worker runs for: its running flag, and the id the
/// frontend gave it at start. Every detection event carries that id.
#[derive(Clone)]
pub(super) struct Live {
    pub(super) active: Arc<AtomicBool>,
    pub(super) session: u64,
}

/// An event's payload with the session it came from. An event can still be on
/// its way to the webview when that session stops, even after the next one
/// starts, so the frontend checks the id before it acts. Every event a session
/// emits carries it, as `{ session, data }`: lifecycle, transcript and
/// detection events alike. An `stt_ended` from an old run can land after a new
/// start, and must not end the new one.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub(super) struct Tagged<T> {
    pub(super) session: u64,
    pub(super) data: T,
}

/// The status event a provider event becomes, tagged with the run's session.
/// Words and speech start are not status events.
pub(super) fn provider_status(
    session: u64,
    event: &TranscriptEvent,
) -> Option<(&'static str, Tagged<Option<String>>)> {
    let (name, data) = match event {
        TranscriptEvent::Error(msg) => {
            log::error!("[STT] Error: {msg}");
            ("stt_error", Some(msg.clone()))
        }
        TranscriptEvent::Connected => {
            log::info!("[STT] Connected");
            ("stt_connected", None)
        }
        TranscriptEvent::Disconnected => {
            log::warn!("[STT] Disconnected");
            ("stt_disconnected", None)
        }
        _ => return None,
    };
    Some((name, Tagged { session, data }))
}

/// Emit an event tagged with the session it came from.
pub(super) fn emit_tagged<S: serde::Serialize + Clone, R: Runtime>(
    app: &AppHandle<R>,
    event: &str,
    session: u64,
    data: S,
) {
    let _ = app.emit(event, Tagged { session, data });
}

/// Whether a session acts on what it hears. A Test mic run doesn't. Older
/// frontends send no flag, and their sessions are all real.
pub(super) fn acts_on_speech(test: Option<bool>) -> bool {
    !test.unwrap_or(false)
}

/// Whether "switch to NIV" and the like switch the Bible. Setup's practice
/// session detects verses but leaves the Bible picked in setup alone.
pub(super) fn obeys_commands(test: Option<bool>, practice: Option<bool>) -> bool {
    acts_on_speech(test) && !practice.unwrap_or(false)
}

/// Emit a detection result, tagged with its session, only while that session
/// is still running. Each session has its own flag, so a lookup that finishes
/// after a stop stays quiet even when a new session has already started.
pub(super) fn emit_if_live<S: serde::Serialize + Clone, R: Runtime>(
    app: &AppHandle<R>,
    live: &Live,
    event: &str,
    data: S,
) {
    if live.active.load(Ordering::SeqCst) {
        emit_tagged(app, event, live.session, data);
    }
}

/// The session a kind of failure was last told in, so the log and the operator hear it once a
/// session.
pub(super) struct ToldOnce(AtomicU64);

impl ToldOnce {
    pub(super) const fn new() -> Self {
        Self(AtomicU64::new(u64::MAX))
    }

    /// True the first time `session` fails, false for the repeats.
    fn first_in(&self, session: u64) -> bool {
        self.0.swap(session, Ordering::Relaxed) != session
    }

    /// `what` broke with `e`: tell the operator with `event`, unless this session has.
    pub(super) fn failed<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        live: &Live,
        event: &str,
        what: &str,
        e: &dyn std::fmt::Display,
    ) {
        if self.first_in(live.session) {
            log::warn!("[STT] {what} failed: {e}");
            emit_if_live(app, live, event, ());
        } else {
            log::debug!("[STT] {what} failed: {e}");
        }
    }
}

/// The Bible couldn't be read for something the speaker asked for.
pub(super) fn bible_read_failed<R: Runtime>(
    app: &AppHandle<R>,
    live: &Live,
    what: &str,
    e: &dyn std::fmt::Display,
) {
    static TOLD: ToldOnce = ToldOnce::new();
    TOLD.failed(app, live, crate::events::EVENT_BIBLE_UNREAD, what, e);
}

/// Why a session ended on its own, and the active translation once it did. A
/// voice command's event can come after `stt_ended`, and the frontend drops it
/// then, so the picker takes the translation from here.
#[derive(Clone, serde::Serialize)]
pub(super) struct SttEnded {
    pub(super) error: Option<String>,
    #[serde(flatten)]
    pub(super) translation: ActiveTranslation,
}

/// Clear a session that ended on its own and return the active translation,
/// or None when a stop cleared it first. It runs under the state lock, like
/// [`stop_session`], so no voice command from this session can switch after.
pub(super) fn end_session(app_state: &AppState, active: &AtomicBool) -> Option<ActiveTranslation> {
    active
        .swap(false, Ordering::SeqCst)
        .then(|| app_state.active_translation())
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::events::TranscriptPayload;

    fn flags() -> (Arc<AtomicBool>, Arc<AtomicBool>) {
        (
            Arc::new(AtomicBool::new(true)),
            Arc::new(AtomicBool::new(true)),
        )
    }

    #[test]
    fn failed_setup_releases_the_session() {
        let (stt, audio) = flags();
        drop(Reservation::new(&stt, &audio));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn detection_events_carry_their_session() {
        let json = serde_json::to_value(Tagged {
            session: 7,
            data: vec![1, 2],
        })
        .unwrap();
        assert_eq!(json, serde_json::json!({ "session": 7, "data": [1, 2] }));
    }

    #[test]
    fn a_stop_that_lands_before_its_start_keeps_the_mic_closed() {
        let mut app_state = AppState::new();
        // The stop for session 5 arrives while its start is still queued.
        stop_session(&mut app_state, Some(5));

        assert_eq!(
            reserve_session(&mut app_state, 5).err().as_deref(),
            Some(STOPPED_WHILE_STARTING)
        );
        assert!(!app_state.stt_active.load(Ordering::SeqCst));
        assert!(!app_state.audio_active.load(Ordering::SeqCst));

        // The next session starts as normal, and its own stop reaches it.
        let (stt, audio) = reserve_session(&mut app_state, 6).unwrap();
        assert!(stt.load(Ordering::SeqCst));
        stop_session(&mut app_state, Some(7));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn a_reloaded_webview_can_start_with_lower_ids() {
        let mut app_state = AppState::new();
        stop_session(&mut app_state, Some(900));
        // The boot stop of the new webview replaces the old id.
        stop_session(&mut app_state, None);
        assert!(reserve_session(&mut app_state, 11).is_ok());
    }

    #[test]
    fn a_boot_stop_stops_a_session_from_the_last_webview() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 900).unwrap();
        stop_session(&mut app_state, None);
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_stop_from_an_older_session_leaves_the_running_one_alone() {
        let mut app_state = AppState::new();
        // Session 6 was stopped by id 7, and session 8 is running when a
        // duplicate stop for id 7 finally arrives.
        reserve_session(&mut app_state, 6).unwrap();
        stop_session(&mut app_state, Some(7));
        let (stt, audio) = reserve_session(&mut app_state, 8).unwrap();

        // The late stop is not an error: it replies, and changes nothing.
        assert_eq!(
            stop_session(&mut app_state, Some(7)),
            app_state.active_translation()
        );
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
        assert_eq!(app_state.stt_stopped_through, 7);

        // Its own stop still works.
        stop_session(&mut app_state, Some(9));
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_stop_never_moves_the_stopped_id_back() {
        let mut app_state = AppState::new();
        stop_session(&mut app_state, Some(9));
        // A duplicate stop for 7 lands after the stop for 9, with nothing running.
        stop_session(&mut app_state, Some(7));
        assert_eq!(app_state.stt_stopped_through, 9);
        // A start for 8, sent before the stop for 9, stays refused.
        assert_eq!(
            reserve_session(&mut app_state, 8).err().as_deref(),
            Some(STOPPED_WHILE_STARTING)
        );
    }

    #[test]
    fn provider_status_events_carry_their_session() {
        let ended = serde_json::to_value(Tagged {
            session: 3,
            data: Some("socket closed".to_string()),
        })
        .unwrap();
        assert_eq!(
            ended,
            serde_json::json!({ "session": 3, "data": "socket closed" })
        );

        let status = |event: &TranscriptEvent| {
            provider_status(4, event)
                .map(|(name, payload)| (name, serde_json::to_value(payload).unwrap()))
        };
        assert_eq!(
            status(&TranscriptEvent::Connected),
            Some((
                "stt_connected",
                serde_json::json!({ "session": 4, "data": null })
            ))
        );
        assert_eq!(
            status(&TranscriptEvent::Disconnected),
            Some((
                "stt_disconnected",
                serde_json::json!({ "session": 4, "data": null })
            ))
        );
        assert_eq!(
            status(&TranscriptEvent::Error("bad key".into())),
            Some((
                "stt_error",
                serde_json::json!({ "session": 4, "data": "bad key" })
            ))
        );
        assert_eq!(status(&TranscriptEvent::SpeechStarted), None);
    }

    #[test]
    fn lost_speech_and_a_late_start_leave_the_status_alone() {
        let missed = TranscriptEvent::Missed("some speech was lost".into());
        let late = TranscriptEvent::Late("words come late".into());
        assert_eq!(provider_status(4, &missed), None);
        assert_eq!(provider_status(4, &late), None);
    }

    #[test]
    fn heard_words_are_tagged_like_every_other_event() {
        let json = serde_json::to_value(Tagged {
            session: 9,
            data: TranscriptPayload {
                text: "in the beginning".into(),
                is_final: true,
                confidence: 1.0,
            },
        })
        .unwrap();
        assert_eq!(json["session"], 9);
        assert_eq!(json["data"]["text"], "in the beginning");
    }

    #[test]
    fn a_mic_test_does_not_act_on_what_it_hears() {
        assert!(!acts_on_speech(Some(true)));
        assert!(acts_on_speech(Some(false)));
        assert!(acts_on_speech(None));
    }

    #[test]
    fn practice_hears_verses_but_not_bible_switches() {
        assert!(!obeys_commands(None, Some(true)));
        assert!(!obeys_commands(Some(true), None));
        assert!(obeys_commands(None, Some(false)));
        assert!(obeys_commands(None, None));
    }

    #[test]
    fn a_stop_that_overtakes_its_start_keeps_the_mic_closed() {
        let mut state = AppState::new();
        // Test mic closes before its start reaches the backend.
        assert!(!request_stop(&mut state, Some(4)));
        assert!(reserve_session(&mut state, 4).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
        // The next start is not held back by it.
        let (stt, _) = reserve_session(&mut state, 5).expect("a later start runs");
        assert!(stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_stop_after_the_start_stops_that_session() {
        let mut state = AppState::new();
        let (stt, audio) = reserve_session(&mut state, 4).expect("start");
        assert!(request_stop(&mut state, Some(4)));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 5).is_ok());
    }

    #[test]
    fn an_unused_stop_does_not_hold_back_a_later_start() {
        let mut state = AppState::new();
        request_stop(&mut state, Some(2));
        assert!(reserve_session(&mut state, 3).is_ok());
        request_stop(&mut state, None);
        assert!(reserve_session(&mut state, 2).is_ok());
    }

    #[test]
    fn two_stops_that_overtake_their_starts_keep_the_mic_closed() {
        let mut state = AppState::new();
        // Test mic opens and closes twice before either start gets here.
        assert!(!request_stop(&mut state, Some(1)));
        assert!(!request_stop(&mut state, Some(3)));
        assert!(reserve_session(&mut state, 1).is_err());
        assert!(reserve_session(&mut state, 3).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
    }

    #[test]
    fn a_late_start_after_a_newer_session_stopped_stays_closed() {
        let mut state = AppState::new();
        // start(4) is still on its way when it is stopped.
        assert!(!request_stop(&mut state, Some(4)));
        let (stt, _) = reserve_session(&mut state, 6).expect("a newer start runs");
        assert!(request_stop(&mut state, Some(6)));
        assert!(!stt.load(Ordering::SeqCst));
        // start(4) arrives last and must not open the mic.
        assert!(reserve_session(&mut state, 4).is_err());
        assert!(!state.stt_active.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 8).is_ok());
    }

    #[test]
    fn a_stop_for_an_older_session_leaves_the_running_one_alone() {
        let mut state = AppState::new();
        let (stt, audio) = reserve_session(&mut state, 6).expect("start");
        assert!(!request_stop(&mut state, Some(4)));
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 4).is_err());
    }

    #[test]
    fn a_stop_for_a_newer_session_also_stops_an_older_one_still_running() {
        let mut state = AppState::new();
        // The frontend moved on to session 5 while session 3 still ran here.
        let (stt, audio) = reserve_session(&mut state, 3).expect("start");
        assert!(request_stop(&mut state, Some(5)));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(!audio.load(Ordering::SeqCst));
    }

    #[test]
    fn a_stop_without_a_session_lets_a_reloaded_webview_start_from_one() {
        let mut state = AppState::new();
        let (stt, _) = reserve_session(&mut state, 9).expect("start");
        request_stop(&mut state, Some(9));
        // A stop whose start never came is left over too.
        request_stop(&mut state, Some(1));
        // The webview reloads. Its boot stop sends no session.
        assert!(!request_stop(&mut state, None));
        assert!(!stt.load(Ordering::SeqCst));
        assert!(reserve_session(&mut state, 1).is_ok());
    }

    #[test]
    fn a_stop_without_a_session_stops_whatever_runs() {
        let mut state = AppState::new();
        let (stt, _) = reserve_session(&mut state, 3).expect("start");
        assert!(request_stop(&mut state, None));
        assert!(!stt.load(Ordering::SeqCst));
    }

    #[test]
    fn a_failure_is_told_once_per_session() {
        let told = ToldOnce::new();
        assert!(told.first_in(3));
        assert!(!told.first_in(3));
        assert!(told.first_in(4));
    }

    #[test]
    fn kept_reservation_leaves_the_session_running() {
        let (stt, audio) = flags();
        Reservation::new(&stt, &audio).keep();
        assert!(stt.load(Ordering::SeqCst));
        assert!(audio.load(Ordering::SeqCst));
    }
}
