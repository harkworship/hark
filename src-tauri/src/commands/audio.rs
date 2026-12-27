#![expect(clippy::needless_pass_by_value, reason = "Tauri command extractors require pass-by-value")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Runtime, State};

use crate::events::{AudioLevelPayload, EVENT_AUDIO_LEVEL};
use crate::state::{lock_or_recover, AppState};
use hark_audio::{AudioConfig, AudioFrame, DeviceInfo};

const EVENT_MIC_CHECK_OPENED: &str = "mic_check_opened";
const EVENT_MIC_CHECK_ENDED: &str = "mic_check_ended";

/// The running mic check, if there is one.
static MIC_CHECK: Mutex<MicCheck> = Mutex::new(MicCheck { stop: None });

/// Holds the stop flag of the one mic check that may run. Starting a check
/// and stopping the one before happen together under its lock, so two checks
/// started at once cannot both stop the old one and then both keep running.
struct MicCheck {
    stop: Option<Arc<AtomicBool>>,
}

impl MicCheck {
    /// Stop the running check, if any, and claim the slot for a new one.
    fn begin(&mut self) -> Arc<AtomicBool> {
        self.end();
        let stop = Arc::new(AtomicBool::new(false));
        self.stop = Some(stop.clone());
        stop
    }

    /// Stop the running check, if any.
    fn end(&mut self) {
        if let Some(stop) = self.stop.take() {
            stop.store(true, Ordering::SeqCst);
        }
    }
}

/// List all available audio input devices. Asking the OS can take a while,
/// so it runs off the main thread and the window keeps drawing. No mic at all
/// is an empty list, so a mic that was unplugged shows as gone.
#[tauri::command]
pub async fn get_audio_devices() -> Result<Vec<DeviceInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| listed(hark_audio::device::enumerate_devices()))
        .await
        .map_err(|e| e.to_string())?
}

fn listed(
    found: Result<Vec<DeviceInfo>, hark_audio::error::AudioError>,
) -> Result<Vec<DeviceInfo>, String> {
    match found {
        Err(hark_audio::error::AudioError::NoInputDevices) => Ok(Vec::new()),
        other => other.map_err(|e| e.to_string()),
    }
}

/// Change the mic boost. A running transcription or mic check picks it up on
/// its next audio callback.
#[tauri::command]
pub fn set_mic_gain(state: State<'_, Mutex<AppState>>, gain: f32) {
    lock_or_recover(&state).mic_gain.set(gain);
}

/// Open the mic so the settings can show its level while Hark is not
/// listening. It emits `audio_level` like transcription does and nothing else.
/// Its levels have no session, so they are tagged with `null` (see
/// [`check_level`]).
/// While transcription runs this does nothing, because transcription already
/// sends levels from the same device.
///
/// Start and stop are both sync commands, so they run in the order the
/// window sends them and a stop cannot overtake the start before it. The
/// device opens on the check's own thread. `check` is the window's id for
/// this start: `mic_check_opened` carries it once the mic is open, and
/// `mic_check_ended` when the mic can't open or goes away, but not when the
/// check is stopped.
#[tauri::command]
pub fn start_mic_check<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Mutex<AppState>>,
    device_id: Option<String>,
    check: Option<u64>,
) -> Result<(), String> {
    let check = check.unwrap_or(0);
    let (gain, stop) = {
        let app_state = lock_or_recover(&state);
        if app_state.audio_active.load(Ordering::SeqCst) {
            return Ok(());
        }
        // Claimed under the app state lock, which transcription also holds
        // when it ends the check, so the two cannot cross.
        let stop = lock_or_recover(&MIC_CHECK).begin();
        (app_state.mic_gain.clone(), stop)
    };

    // `AudioCapture` is not Send, so the capture lives and dies on this thread.
    std::thread::Builder::new()
        .name("mic-check".into())
        .spawn(move || {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let (frames_tx, frames_rx) = crossbeam_channel::bounded::<AudioFrame>(16);
            let loan = crate::shared_input::INPUT.lend(device_id.as_ref());
            let config = AudioConfig { device_id, gain };
            let lost = Arc::new(AtomicBool::new(false));
            let capture = match hark_audio::capture::start(config, frames_tx, lost.clone()) {
                Ok(capture) => capture,
                Err(e) => {
                    log::warn!("Mic check could not open the mic: {e}");
                    let _ = app.emit(EVENT_MIC_CHECK_ENDED, check);
                    return;
                }
            };
            let _ = app.emit(EVENT_MIC_CHECK_OPENED, check);
            let mut count: u64 = 0;
            while !stop.load(Ordering::SeqCst) && !lost.load(Ordering::SeqCst) {
                match frames_rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(frame) => {
                        loan.offer(&frame);
                        count += 1;
                        if count.is_multiple_of(4) {
                            let level = hark_audio::meter::compute_level(&frame.samples);
                            let _ = app.emit(EVENT_AUDIO_LEVEL, check_level(level.rms, level.peak));
                        }
                    }
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                }
            }
            capture.stop();
            drop(loan);
            let _ = app.emit(EVENT_AUDIO_LEVEL, check_level(0.0, 0.0));
            if !stop.load(Ordering::SeqCst) {
                let _ = app.emit(EVENT_MIC_CHECK_ENDED, check);
            }
        })
        .map(|_| ())
        .map_err(|e| format!("Couldn't start the mic check: {e}"))
}

/// A mic check's level as `audio_level` carries it. Transcription sends
/// `{ session, data }` and the webview drops a level from any session but the
/// one it meters. A check belongs to no session, so its session is `null`, and
/// the webview shows it only while nothing listens.
fn check_level(rms: f32, peak: f32) -> serde_json::Value {
    serde_json::json!({ "session": null, "data": AudioLevelPayload { rms, peak } })
}

/// Close the mic the settings opened. Does nothing when no check is running.
#[tauri::command]
pub fn stop_mic_check() {
    end_mic_check();
}

/// Signal the running mic check, if any, to close the mic.
pub fn end_mic_check() {
    lock_or_recover(&MIC_CHECK).end();
}

#[cfg(test)]
mod tests {
    use super::{check_level, listed, MicCheck};
    use std::sync::atomic::Ordering;

    #[test]
    fn no_mic_at_all_lists_as_empty() {
        let none = listed(Err(hark_audio::error::AudioError::NoInputDevices));
        assert_eq!(none.unwrap().len(), 0);
        let broken = listed(Err(hark_audio::error::AudioError::StreamError("busy".into())));
        assert!(broken.is_err());
    }

    #[test]
    fn a_check_level_has_a_null_session_and_the_meter_reading() {
        let json = check_level(0.25, 0.5);
        assert_eq!(json["session"], serde_json::Value::Null);
        assert_eq!(json["data"]["rms"], 0.25);
        assert_eq!(json["data"]["peak"], 0.5);
    }

    #[test]
    fn a_new_check_stops_the_one_before() {
        let mut checks = MicCheck { stop: None };
        let first = checks.begin();
        let second = checks.begin();
        assert!(first.load(Ordering::SeqCst));
        assert!(!second.load(Ordering::SeqCst));
    }

    #[test]
    fn end_stops_the_newest_check_and_then_does_nothing() {
        let mut checks = MicCheck { stop: None };
        let check = checks.begin();
        checks.end();
        assert!(check.load(Ordering::SeqCst));
        assert!(checks.stop.is_none());
        checks.end();
    }
}
