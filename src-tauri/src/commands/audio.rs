#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, State};

use crate::events::{AudioLevelPayload, EVENT_AUDIO_LEVEL};
use crate::state::{lock_or_recover, AppState};
use hark_audio::{AudioConfig, AudioFrame, DeviceInfo};

/// Stop flag of the running mic check, if there is one.
static MIC_CHECK: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

/// List all available audio input devices.
#[tauri::command]
pub fn get_audio_devices(
    _state: State<'_, Mutex<AppState>>,
) -> Result<Vec<DeviceInfo>, String> {
    hark_audio::device::enumerate_devices().map_err(|e| e.to_string())
}

/// Change the mic boost. A running transcription or mic check picks it up on
/// its next audio callback.
#[tauri::command]
pub fn set_mic_gain(state: State<'_, Mutex<AppState>>, gain: f32) {
    lock_or_recover(&state).mic_gain.set(gain);
}

/// Open the mic so the settings can show its level while Hark is not
/// listening. It emits `audio_level` like transcription does and nothing else.
/// While transcription runs this does nothing, because transcription already
/// sends levels from the same device.
#[tauri::command]
pub async fn start_mic_check(
    app: AppHandle,
    state: State<'_, Mutex<AppState>>,
    device_id: Option<String>,
) -> Result<(), String> {
    let gain = {
        let app_state = lock_or_recover(&state);
        if app_state.audio_active.load(Ordering::SeqCst) {
            return Ok(());
        }
        app_state.mic_gain.clone()
    };
    end_mic_check();

    let stop = Arc::new(AtomicBool::new(false));
    *lock_or_recover(&MIC_CHECK) = Some(stop.clone());

    // `AudioCapture` is not Send, so the capture lives and dies on this thread.
    // It reports whether the device opened before it starts pumping levels.
    let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    std::thread::Builder::new()
        .name("mic-check".into())
        .spawn(move || {
            let (frames_tx, frames_rx) = crossbeam_channel::bounded::<AudioFrame>(16);
            let config = AudioConfig { device_id, sample_rate: 16_000, gain };
            let lost = Arc::new(AtomicBool::new(false));
            let capture = match hark_audio::capture::start(config, frames_tx, lost.clone()) {
                Ok(capture) => {
                    let _ = opened_tx.send(Ok(()));
                    capture
                }
                Err(e) => {
                    let _ = opened_tx.send(Err(e.to_string()));
                    return;
                }
            };
            let mut count: u64 = 0;
            while !stop.load(Ordering::SeqCst) && !lost.load(Ordering::SeqCst) {
                match frames_rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(frame) => {
                        count += 1;
                        if count % 4 == 0 {
                            let level = hark_audio::meter::compute_level(&frame.samples);
                            let _ = app.emit(
                                EVENT_AUDIO_LEVEL,
                                AudioLevelPayload { rms: level.rms, peak: level.peak },
                            );
                        }
                    }
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                }
            }
            capture.stop();
            let _ = app.emit(EVENT_AUDIO_LEVEL, AudioLevelPayload { rms: 0.0, peak: 0.0 });
        })
        .map_err(|e| format!("Could not start the mic check: {e}"))?;

    opened_rx
        .await
        .map_err(|_| "The mic check stopped before the mic opened".to_string())?
}

/// Close the mic the settings opened. Does nothing when no check is running.
#[tauri::command]
pub fn stop_mic_check() {
    end_mic_check();
}

/// Signal the running mic check, if any, to close the mic.
pub fn end_mic_check() {
    if let Some(stop) = lock_or_recover(&MIC_CHECK).take() {
        stop.store(true, Ordering::SeqCst);
    }
}
