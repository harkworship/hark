//! Bible versions switched by voice, such as "read that in the NIV".

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use hark_bible::BibleError;
use hark_stt::TranscriptEvent;
use tauri::{AppHandle, Manager, Runtime, State};

use super::session::{bible_read_failed, emit_if_live, emit_tagged, Live};
use crate::events::EVENT_BIBLE_MISSING;
use crate::state::{lock_or_recover, number_switch, ActiveTranslation, AppState};

/// A Bible switch the voice asked for, as the frontend hears it. `revision`
/// orders it against switches made in the app, and the event carries the
/// session that heard it.
#[derive(serde::Serialize, Clone)]
struct TranslationSwitch {
    abbreviation: String,
    #[serde(flatten)]
    translation: ActiveTranslation,
}

/// A spoken Bible switch: its number, taken when it was heard, the session
/// that heard it, and the abbreviation it names.
type VoiceSwitch = (u64, Live, String);

/// Spoken Bible switches wait here and apply in order on one thread of their
/// own. The transcript loop hands a switch over and moves on, so it never
/// waits on `AppState`, and a switch is never dropped because something else
/// holds that lock.
static VOICE_SWITCHES: std::sync::OnceLock<std::sync::mpsc::Sender<VoiceSwitch>> =
    std::sync::OnceLock::new();

/// Start the thread that applies queued switches with `apply`, one at a time.
fn start_switcher(
    apply: impl Fn(u64, &Live, &str) + Send + 'static,
) -> std::sync::mpsc::Sender<VoiceSwitch> {
    let (tx, rx) = std::sync::mpsc::channel::<VoiceSwitch>();
    std::thread::Builder::new()
        .name("voice-bible-switch".into())
        .spawn(move || {
            for (revision, live, abbrev) in rx {
                apply(revision, &live, &abbrev);
            }
        })
        .expect("spawn the voice Bible switch thread");
    tx
}

/// The Bible the words being said now have asked for already. The provider
/// sends the same words again and again as it firms them up, and each repeat
/// would undo a switch the operator makes by hand in between.
#[derive(Default)]
pub(super) struct Asked(Option<String>);

impl Asked {
    /// `asked` if these words haven't asked for it before. Once they are
    /// `finished`, the next words start afresh.
    fn anew(&mut self, asked: Option<String>, finished: bool) -> Option<String> {
        let new = asked.filter(|a| self.0.as_ref() != Some(a));
        if finished {
            self.0 = None;
        } else if new.is_some() {
            self.0.clone_from(&new);
        }
        new
    }

    /// Words that came back empty in the end never finish, so the end of the utterance
    /// starts afresh too.
    pub(super) fn note(&mut self, event: &TranscriptEvent) {
        if matches!(event, TranscriptEvent::UtteranceEnd) {
            self.0 = None;
        }
    }
}

/// Number a heard switch now and queue it. A switch made in the app after it
/// was heard gets a higher number, so it wins even if this one applies later.
fn hear_switch(switches: &std::sync::mpsc::Sender<VoiceSwitch>, live: &Live, abbrev: String) {
    let _ = switches.send((number_switch(), live.clone(), abbrev));
}

/// What came of a spoken Bible switch.
#[derive(Debug, PartialEq, Eq)]
enum Switched {
    To(ActiveTranslation),
    /// The Bible asked for isn't on this computer.
    NoSuchBible,
    /// The session that heard it is over, or a newer switch went in first.
    TooLate,
}

/// Make the translation with this abbreviation the active one as switch
/// `revision`, waiting for `AppState` if it is busy. Fails if the translations
/// can't be read. The database is read with the lock released.
fn apply_translation_switch(
    state: &Mutex<AppState>,
    live: &Live,
    revision: u64,
    abbrev: &str,
) -> Result<Switched, BibleError> {
    let _change = crate::state::bible_change();
    let db = crate::state::bible_db(state).map_err(BibleError::Internal)?;
    let mut translations = db.list_translations()?.into_iter();
    let Some(asked) = translations.find(|t| t.abbreviation == abbrev) else {
        return Ok(Switched::NoSuchBible);
    };
    let switched = switch_translation(&mut lock_or_recover(state), live, revision, asked.id);
    Ok(switched.map_or(Switched::TooLate, Switched::To))
}

/// Handle voice translation commands like "read in NIV" or "switch to ESV". The provider may
/// still add to words that aren't `finished`, and `said` keeps one command from switching twice.
/// The command only counts for the session that heard it (see [`switch_translation`]), and its
/// event carries that session.
pub(super) fn check_translation_command<R: Runtime>(
    app: &AppHandle<R>,
    live: &Live,
    said: &mut Asked,
    transcript: &str,
    finished: bool,
) {
    let detector_state: State<'_, Mutex<hark_detection::DirectDetector>> = app.state();
    let detector = lock_or_recover(&detector_state);
    let asked = if finished {
        detector.detect_translation_command(transcript)
    } else {
        detector.detect_early_translation_command(transcript)
    };
    drop(detector);
    let Some(abbrev) = said.anew(asked, finished) else {
        return;
    };
    let switches = VOICE_SWITCHES.get_or_init(|| {
        let app = app.clone();
        start_switcher(move |revision, live, abbrev| {
            let managed: State<'_, Mutex<AppState>> = app.state();
            match apply_translation_switch(&managed, live, revision, abbrev) {
                Ok(Switched::To(translation)) => {
                    log::info!(
                        "[STT] Voice command: switched to {abbrev} (id={})",
                        translation.translation_id
                    );
                    emit_tagged(
                        &app,
                        "translation_command",
                        live.session,
                        TranslationSwitch {
                            abbreviation: abbrev.to_string(),
                            translation,
                        },
                    );
                }
                Ok(Switched::NoSuchBible) => {
                    log::info!("[STT] Voice command for {abbrev}, which isn't on this computer");
                    emit_if_live(&app, live, EVENT_BIBLE_MISSING, abbrev);
                }
                Ok(Switched::TooLate) => {
                    log::info!("[STT] Voice command for {abbrev} came too late to change it");
                }
                Err(e) => bible_read_failed(&app, live, "Changing the Bible by voice", &e),
            }
        })
    });
    hear_switch(switches, live, abbrev);
}

/// Set the active translation for a voice command as switch `revision`, but
/// only if the session that heard it is still the running one. The check is
/// under the state lock, which a stop or a new start also takes, so a command
/// from a capture the operator already stopped, or switched mics away from,
/// changes nothing. Returns `None` too when a newer switch is in force.
pub(super) fn switch_translation(
    app_state: &mut AppState,
    live: &Live,
    revision: u64,
    id: i64,
) -> Option<ActiveTranslation> {
    let current =
        Arc::ptr_eq(&app_state.stt_active, &live.active) && live.active.load(Ordering::SeqCst);
    if !current {
        return None;
    }
    let won = app_state.apply_switch(revision, id);
    (won.revision == revision).then_some(won)
}

#[cfg(test)]
mod tests {
    use super::super::session::{end_session, reserve_session, stop_session, SttEnded};
    use super::*;
    use crate::commands::bible::receive_switch;
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;
    use tauri::ipc::InvokeBody;

    #[test]
    fn a_translation_command_switches_while_its_session_runs() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live {
            active: app_state.stt_active.clone(),
            session: 1,
        };

        assert!(switch_translation(&mut app_state, &live, number_switch(), 3).is_some());
        assert_eq!(app_state.active_translation_id, 3);
    }

    #[test]
    fn every_translation_change_bumps_the_revision() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live {
            active: app_state.stt_active.clone(),
            session: 1,
        };

        // The picker, then a voice command, then the picker back to the first one.
        let picked = app_state.apply_switch(number_switch(), 2);
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        let back = app_state.apply_switch(number_switch(), 2);
        assert_eq!(picked.translation_id, 2);
        assert_eq!(voiced.translation_id, 3);
        assert_eq!(back.translation_id, 2);
        assert!(picked.revision < voiced.revision && voiced.revision < back.revision);
        let json = serde_json::to_value(back).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "translation_id": 2, "revision": back.revision })
        );
    }

    #[test]
    fn a_translation_command_from_a_stopped_session_changes_nothing() {
        let mut app_state = AppState::new();
        let old = Live {
            active: Arc::new(AtomicBool::new(true)),
            session: 1,
        };
        app_state.stt_active = old.active.clone();
        // The operator switched mics: the old capture stopped and a new one started.
        old.active.store(false, Ordering::SeqCst);
        app_state.stt_active = Arc::new(AtomicBool::new(true));

        assert!(switch_translation(&mut app_state, &old, number_switch(), 3).is_none());
        assert_eq!(
            app_state.active_translation(),
            ActiveTranslation {
                translation_id: 1,
                revision: 0
            }
        );
    }

    #[test]
    fn a_translation_command_needs_the_current_session_not_just_a_running_flag() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let other = Live {
            active: Arc::new(AtomicBool::new(true)),
            session: 1,
        };

        assert!(switch_translation(&mut app_state, &other, number_switch(), 3).is_none());
        assert_eq!(app_state.active_translation_id, 1);

        assert_eq!(app_state.active_translation_id, 1);
    }

    #[test]
    fn a_stop_replies_with_a_translation_its_session_switched_to() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 2).unwrap();
        let live = Live {
            active: stt,
            session: 2,
        };

        // "read in NIV" lands just before the mic switch stops this session.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        assert_eq!(stop_session(&mut app_state, Some(3)), voiced);

        // Nothing from the stopped session can switch after the reply.
        assert!(switch_translation(&mut app_state, &live, number_switch(), 5).is_none());
        assert_eq!(app_state.active_translation_id, 3);
    }

    #[test]
    fn a_stop_after_the_session_ended_on_its_own_still_replies_with_the_translation() {
        let mut app_state = AppState::new();
        let (stt, _) = reserve_session(&mut app_state, 2).unwrap();
        let live = Live {
            active: stt,
            session: 2,
        };

        // "read in NIV", then the provider ends just as the operator presses
        // Stop. The webview drops stt_ended once its stop has begun.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        assert!(end_session(&app_state, &live.active).is_some());

        let reply = stop_session(&mut app_state, Some(3));
        assert_eq!(
            reply,
            ActiveTranslation {
                translation_id: 3,
                revision: voiced.revision
            }
        );
        let json = serde_json::to_value(reply).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "translation_id": 3, "revision": voiced.revision })
        );
    }

    #[test]
    fn an_ended_session_carries_a_translation_it_switched_to() {
        let mut app_state = AppState::new();
        app_state.stt_active = Arc::new(AtomicBool::new(true));
        let live = Live {
            active: app_state.stt_active.clone(),
            session: 1,
        };

        // "read in NIV" lands just before the provider dies.
        let voiced = switch_translation(&mut app_state, &live, number_switch(), 3).unwrap();
        let translation = end_session(&app_state, &live.active).unwrap();
        let json = serde_json::to_value(SttEnded {
            error: Some("closed".into()),
            translation,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "error": "closed", "translation_id": 3, "revision": voiced.revision })
        );

        // Nothing from the ended session can switch after it, and a second end
        // (or a stop that got there first) sends nothing.
        assert!(switch_translation(&mut app_state, &live, number_switch(), 5).is_none());
        assert_eq!(end_session(&app_state, &live.active), None);
    }

    /// The words come again and again while they are being said. The operator
    /// can change the Bible back in that time, and that has to hold.
    #[test]
    fn words_sent_again_ask_for_a_bible_once() {
        let esv = || Some("ESV".to_string());
        let mut said = super::Asked::default();
        assert_eq!(said.anew(None, false), None);
        assert_eq!(said.anew(esv(), false), esv());
        assert_eq!(said.anew(esv(), false), None);
        assert_eq!(said.anew(None, false), None);
        assert_eq!(said.anew(esv(), true), None);

        assert_eq!(said.anew(esv(), true), esv(), "said again later");
        assert_eq!(said.anew(esv(), false), esv());
        let niv = || Some("NIV".to_string());
        assert_eq!(said.anew(niv(), true), niv(), "the last words settled on another");
    }

    /// Deepgram can take back what it first heard, and then sends no last words.
    #[test]
    fn a_bible_asked_for_in_words_that_were_taken_back_can_be_asked_for_again() {
        let esv = || Some("ESV".to_string());
        let mut said = super::Asked::default();
        assert_eq!(said.anew(esv(), false), esv());
        said.note(&TranscriptEvent::SpeechStarted);
        assert_eq!(said.anew(esv(), false), None, "still the same words");
        said.note(&TranscriptEvent::UtteranceEnd);
        assert_eq!(said.anew(esv(), false), esv(), "asked for again later");
    }

    #[test]
    fn a_voice_switch_waits_for_a_busy_state_instead_of_dropping() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::new(db));
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let live = Live {
            active: Arc::clone(&state.lock().unwrap().stt_active),
            session: 1,
        };
        live.active.store(true, Ordering::SeqCst);
        let switches = start_switcher({
            let state = Arc::clone(&state);
            move |revision, live, abbrev| {
                let done = apply_translation_switch(&state, live, revision, abbrev).unwrap();
                let _ = done_tx.send(match done {
                    Switched::To(won) => Ok(won.translation_id),
                    other => Err(other),
                });
            }
        });
        // Something else, such as a search, holds AppState when the switch is heard.
        let busy = state.lock().unwrap();
        hear_switch(&switches, &live, "NIV".into());
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        drop(busy);
        assert_eq!(
            done_rx.recv_timeout(Duration::from_secs(5)).unwrap(),
            Ok(2)
        );
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
        // Switches apply in the order they were heard.
        hear_switch(&switches, &live, "KJV".into());
        hear_switch(&switches, &live, "NIV".into());
        hear_switch(&switches, &live, "XYZ".into());
        let got: Vec<_> = (0..3)
            .map(|_| done_rx.recv_timeout(Duration::from_secs(5)).unwrap())
            .collect();
        assert_eq!(got, [Ok(1), Ok(2), Err(Switched::NoSuchBible)]);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
        // A Bible that is here, asked for as the session ends, isn't called missing.
        live.active.store(false, Ordering::SeqCst);
        hear_switch(&switches, &live, "KJV".into());
        let late = done_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(late, Err(Switched::TooLate));
    }

    #[test]
    fn a_voice_switch_that_cannot_read_the_bibles_says_so() {
        let app_state = AppState::new();
        let live = Live {
            active: Arc::clone(&app_state.stt_active),
            session: 1,
        };
        live.active.store(true, Ordering::SeqCst);
        let state = Mutex::new(app_state);
        // The library didn't open, so no Bible can be called missing.
        assert!(apply_translation_switch(&state, &live, number_switch(), "NIV").is_err());

        // A library with its hymns but no Bible tables.
        let (db, _bundled, _user) = hark_bible::testing::fixture();
        state.lock().unwrap().bible_db = Some(Arc::new(db));
        assert!(apply_translation_switch(&state, &live, number_switch(), "NIV").is_err());
        assert_eq!(state.lock().unwrap().active_translation_id, 1);
    }

    #[test]
    fn a_switch_made_after_a_voice_switch_was_heard_wins_though_the_voice_one_applies_later() {
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV"), (2, "NIV")]);
        let db = Arc::new(db);
        let state = Arc::new(Mutex::new(AppState::new()));
        state.lock().unwrap().bible_db = Some(Arc::clone(&db));
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let live = Live {
            active: Arc::clone(&state.lock().unwrap().stt_active),
            session: 1,
        };
        live.active.store(true, Ordering::SeqCst);
        let switches = start_switcher({
            let state = Arc::clone(&state);
            move |revision, live, abbrev| {
                let _ =
                    done_tx.send(apply_translation_switch(&state, live, revision, abbrev).unwrap());
            }
        });
        // The database is busy, so neither spoken switch can check its name yet.
        let scan = db.hold_connection();
        hear_switch(&switches, &live, "NIV".into());
        hear_switch(&switches, &live, "KJV".into());
        // Then the operator picks NIV in the app.
        let pick = InvokeBody::Json(serde_json::json!({ "translationId": 2 }));
        let click = receive_switch(&pick).unwrap();
        drop(scan);
        let click = click.finish(&state).unwrap();
        for _ in 0..2 {
            done_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        // The pick came after both spoken switches were heard, so it stays.
        assert_eq!(click.translation_id, 2);
        assert_eq!(state.lock().unwrap().active_translation_id, 2);
    }
}
