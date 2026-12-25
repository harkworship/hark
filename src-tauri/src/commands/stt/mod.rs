#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri command extractors require pass-by-value"
)]

mod capture;
mod direct;
mod holds;
mod hymns;
mod listener;
mod loss;
mod meaning;
mod provider;
mod reading;
mod session;
mod translation;
#[cfg(feature = "whisper")]
mod whisper_slot;

use std::sync::atomic::Ordering;
use std::sync::Mutex;

use hark_audio::AudioFrame;
use hark_detection::ReadingMode;
use hark_stt::TranscriptEvent;
use tauri::{AppHandle, Manager, Runtime, State};

use self::capture::FanOut;
use self::listener::Listener;
use self::provider::{deepgram_provider, run_provider, whisper_provider};
use self::reading::reset_reading;
use self::session::{
    acts_on_speech, obeys_commands, reserve_session, stop_session, Live, Reservation,
    STOPPED_WHILE_STARTING,
};
use crate::state::{lock_or_recover, ActiveTranslation, AppState};

/// Start the audio capture to transcription pipeline.
///
/// 1. Opens the microphone with cpal on its own thread, because
///    `AudioCapture` is not `Send` and must stay on one thread.
/// 2. Connects to the selected STT provider, Deepgram (cloud) or Whisper (local).
/// 3. Sends audio to the level meter, which emits `audio_level`, and to STT.
/// 4. Emits `transcript_partial` and `transcript_final` for incoming transcripts.
/// 5. Runs detection on final transcripts and emits `verse_detections`.
///
/// `session` is the frontend's id for this start. Every event from this
/// session carries it, so one that arrives after a stop is dropped there.
///
/// `test` is set for Test mic in Settings, which only shows the words: no
/// voice commands, verse detection, reading mode or hymn spotting.
///
/// Replies with the active translation and its revision, so the frontend
/// picks up a voice command whose event it dropped with the last session (see
/// [`stop_session`]).
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is a field the frontend sends with the command"
)]
#[tauri::command]
pub async fn start_transcription<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Mutex<AppState>>,
    api_key: String,
    device_id: Option<String>,
    gain: Option<f32>,
    provider: Option<String>,
    log_transcripts: Option<bool>,
    session: u64,
    test: Option<bool>,
    practice: Option<bool>,
) -> Result<ActiveTranslation, String> {
    let acts = acts_on_speech(test);
    // Refuse to start twice, or after this session was stopped.
    let (stt_active, audio_active, use_gpu, mic_gain) = {
        let mut app_state = lock_or_recover(&state);
        let (stt_active, audio_active) = reserve_session(&mut app_state, session)?;
        // The settings mic check holds the same device. Transcription takes over
        // and sends the level meter its own readings.
        crate::commands::audio::end_mic_check();
        if let Some(gain) = gain {
            app_state.mic_gain.set(gain);
        }
        (
            stt_active,
            audio_active,
            // "auto" means try the GPU. WhisperProvider also checks
            // cfg!(feature = "vulkan"), so this preference alone doesn't decide the
            // inference device.
            app_state.ai_acceleration == "auto",
            app_state.mic_gain.clone(),
        )
    };

    // Releases the reservation if setup returns early with an error.
    let reservation = Reservation::new(&stt_active, &audio_active);
    let live = Live {
        active: stt_active,
        session,
    };

    // Each session starts with no reading cursor. The last session's flag is
    // already clear, so its workers can no longer move the cursor (see
    // `reading_if_live`), and whatever they moved before is dropped here.
    // A Test mic session never touches it.
    if acts {
        reset_reading(app.state::<Mutex<ReadingMode>>().inner());
        // A verse held from the last session must not be released into this one.
        lock_or_recover(app.state::<Mutex<hark_detection::DirectDetector>>().inner()).reset();
    }

    // Deepgram is the default.
    let provider_name = provider.as_deref().unwrap_or("deepgram");
    log::info!("Starting {provider_name} transcription: device_id={device_id:?}, gain={gain:?}");
    let stt_provider = if provider_name == "whisper" {
        whisper_provider(&app, use_gpu)?
    } else {
        deepgram_provider(api_key)?
    };

    reservation.keep();
    // A stop that came in while the provider was being built wins.
    if !live.active.load(Ordering::SeqCst) {
        audio_active.store(false, Ordering::SeqCst);
        return Err(STOPPED_WHILE_STARTING.into());
    }

    // 10 s of audio. A socket write that stalls for its 4 s timeout stops the provider
    // reading, and 10 s rides that out. Speech it turns away is told, at most once a minute.
    let (audio_tx, audio_rx) = tokio::sync::mpsc::channel::<AudioFrame>(512);
    let fan_out = FanOut {
        app: app.clone(),
        live: live.clone(),
        device_id,
        mic_gain,
        provider: provider_name.to_owned(),
        audio_tx,
    };
    // cpal's `Stream` inside `AudioCapture` is !Send, so it has to be created
    // and dropped on the same thread.
    std::thread::Builder::new()
        .name("audio-fanout".into())
        .spawn(move || fan_out.run())
        .map_err(|e| {
            live.active.store(false, Ordering::SeqCst);
            audio_active.store(false, Ordering::SeqCst);
            format!("Failed to spawn audio fanout thread: {e}")
        })?;

    let (event_tx, event_rx) = tokio::sync::mpsc::channel::<TranscriptEvent>(64);
    tauri::async_runtime::spawn(run_provider(
        app.clone(),
        live.clone(),
        audio_active,
        stt_provider,
        audio_rx,
        event_tx,
    ));

    let commands = obeys_commands(test, practice);
    let listener = Listener::new(app, live, acts, commands, log_transcripts.unwrap_or(false));
    tauri::async_runtime::spawn(listener.run(event_rx));

    Ok(lock_or_recover(&state).active_translation())
}

/// Stop the transcription pipeline, both audio capture and the STT provider.
///
/// `session` is the frontend's id for the session it stops. Its start can
/// still be on its way here, and then it is refused when it arrives. `None` is
/// the boot stop (see [`stop_session`]). The stop always replies with the
/// active translation, even with nothing running.
#[tauri::command]
pub fn stop_transcription(
    state: State<'_, Mutex<AppState>>,
    detector: State<'_, Mutex<hark_detection::DirectDetector>>,
    session: Option<u64>,
) -> ActiveTranslation {
    log::info!("Transcription stop requested");
    let mut app_state = lock_or_recover(&state);
    let reply = stop_session(&mut app_state, session);
    // A verse held when the session stopped is not released into the next one.
    if !app_state.stt_active.load(Ordering::SeqCst) {
        lock_or_recover(&detector).reset();
    }
    reply
}

#[cfg(test)]
mod tests;
