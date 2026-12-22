//! The two ways to turn speech into words, Whisper on this computer and Deepgram online.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use hark_audio::AudioFrame;
use hark_stt::{DeepgramClient, SttConfig, SttProvider, TranscriptEvent};
use tauri::{AppHandle, Manager, State};

use super::session::{emit_tagged, end_session, Live, SttEnded};
#[cfg(feature = "whisper")]
use super::whisper_slot::{wait_for_old_worker, OLD_WORKER_WAIT, WHISPER_SLOT};
use crate::state::{lock_or_recover, AppState};

/// Whisper, on this computer.
#[cfg(feature = "whisper")]
pub(super) fn whisper_provider(
    app: &AppHandle,
    state: &Mutex<AppState>,
    use_gpu: bool,
) -> Result<SttProvider, String> {
    use crate::commands::whisper_model;
    if !whisper_model::processor_supported() {
        return Err(whisper_model::OLD_PROCESSOR.into());
    }
    let model_path =
        whisper_model::find_model(app).ok_or_else(|| whisper_model::NO_MODEL.to_string())?;
    let n_threads = whisper_model::whisper_threads();
    log::info!(
        "Whisper model={}, threads={n_threads}",
        model_path.display()
    );

    let provider = hark_stt::WhisperProvider::new(model_path, None, n_threads, use_gpu);
    // device_label() is the device we asked for, which may not be the one in
    // use. whisper.cpp falls back to CPU without telling us if Vulkan fails at
    // model load, and the stored label isn't updated. We accept that.
    let device = provider.device_label().to_string();
    log::info!("Whisper device: {device}");
    lock_or_recover(state).whisper_device = device;
    Ok(SttProvider::Whisper(provider))
}

#[cfg(not(feature = "whisper"))]
pub(super) fn whisper_provider(
    _app: &AppHandle,
    _state: &Mutex<AppState>,
    _use_gpu: bool,
) -> Result<SttProvider, String> {
    Err("Whisper support not compiled. Rebuild with --features whisper".into())
}

/// Deepgram, over the internet, with the key from Settings or the environment.
pub(super) fn deepgram_provider(
    state: &Mutex<AppState>,
    api_key: String,
) -> Result<SttProvider, String> {
    let api_key = if api_key.is_empty() {
        std::env::var("DEEPGRAM_API_KEY").unwrap_or_default()
    } else {
        api_key
    };
    if api_key.is_empty() {
        return Err(
            "No Deepgram API key provided. Set it in Settings or via DEEPGRAM_API_KEY env var."
                .into(),
        );
    }
    lock_or_recover(state).whisper_device = "n/a (cloud)".to_string();
    Ok(SttProvider::Deepgram(DeepgramClient::new(SttConfig {
        api_key,
        model: "nova-3".to_string(),
        language: None,
    })))
}

/// Runs the STT provider (Deepgram WS+REST or local Whisper) until it ends, and tells
/// the frontend when it ended on its own.
pub(super) async fn run_provider(
    app: AppHandle,
    live: Live,
    audio_active: Arc<AtomicBool>,
    provider: SttProvider,
    audio_rx: tokio::sync::mpsc::Receiver<AudioFrame>,
    event_tx: tokio::sync::mpsc::Sender<TranscriptEvent>,
) {
    let name = provider.name().to_string();
    // The mic is already open, so speech said while the last worker finishes
    // waits in the audio channel. The wait costs time to the first word, not words.
    #[cfg(feature = "whisper")]
    let ready = if name == "whisper" {
        let slot = WHISPER_SLOT.get_or_init(Arc::default);
        // The worker owns the slot, so it is freed only when the model is dropped.
        wait_for_old_worker(slot, &live.active, OLD_WORKER_WAIT)
            .await
            .map(|slot| provider.in_slot(slot))
    } else {
        Ok(provider)
    };
    #[cfg(not(feature = "whisper"))]
    let ready: Result<SttProvider, String> = Ok(provider);
    let error = match ready {
        Ok(provider) => provider.start(audio_rx, event_tx).await.err().map(|e| {
            log::error!("[STT-{name}] Provider failed: {e}");
            e.to_string()
        }),
        Err(message) => Some(message),
    };
    // The flag is still set only when the provider ended on its own. A stop
    // from the frontend clears it first and the frontend already knows.
    let managed: State<'_, Mutex<AppState>> = app.state();
    let ended = end_session(&lock_or_recover(&managed), &live.active);
    if let Some(translation) = ended {
        audio_active.store(false, Ordering::SeqCst);
        emit_tagged(
            &app,
            "stt_ended",
            live.session,
            SttEnded { error, translation },
        );
    }
    log::info!("[STT-{name}] Provider task exited");
}
