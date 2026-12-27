//! The microphone thread: opens the device, passes its sound on and brings it back when it drops.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use hark_audio::{AudioConfig, AudioFrame};
use tauri::{AppHandle, Emitter, Runtime};

use super::loss::{pause_before_retry, pump, tell_at_stop, Dropped, Pumped, Reading};
use super::session::{emit_tagged, Live, Tagged};
use crate::events::{
    AudioLevelPayload, EVENT_AUDIO_LEVEL, EVENT_AUDIO_SOURCE_LOST, EVENT_AUDIO_SOURCE_RECOVERED,
};
use crate::shared_input::{Loan, INPUT};

/// Whether a run told the frontend its mic is gone. Opening the capture again
/// proves nothing, since a stream can open and deliver no frames, so only a
/// frame reports the mic back. Both events carry the run's session, so a late
/// one from a run a mic change replaced does not touch the new run.
struct MicWatch {
    session: u64,
    lost: bool,
}

impl MicWatch {
    fn new(session: u64) -> Self {
        Self {
            session,
            lost: false,
        }
    }

    /// Capture failed to open, errored, or went quiet. The lost event, the
    /// first time only.
    fn lose(&mut self) -> Option<Tagged<()>> {
        if std::mem::replace(&mut self.lost, true) {
            return None;
        }
        Some(Tagged {
            session: self.session,
            data: (),
        })
    }

    /// A frame arrived. The back event, when it ends a reported loss.
    fn frame(&mut self) -> Option<Tagged<()>> {
        if !std::mem::replace(&mut self.lost, false) {
            return None;
        }
        Some(Tagged {
            session: self.session,
            data: (),
        })
    }
}

/// One session's audio thread. It opens the mic, emits `audio_level`, and passes the
/// frames on to the STT provider.
pub(super) struct FanOut<R: Runtime> {
    pub(super) app: AppHandle<R>,
    pub(super) live: Live,
    pub(super) device_id: Option<String>,
    pub(super) mic_gain: hark_audio::Gain,
    pub(super) provider: String,
    pub(super) audio_tx: tokio::sync::mpsc::Sender<AudioFrame>,
}

impl<R: Runtime> FanOut<R> {
    /// Runs until `stop_transcription` clears the session's flag. It rebuilds the
    /// capture each time the device is lost and comes back.
    pub(super) fn run(self) {
        // cpal's stream-error callback sets this when the OS device disappears.
        // `read` checks it, along with frame silence, to notice the loss.
        let device_lost = Arc::new(AtomicBool::new(false));
        // Held across a lost mic too, so the sound background never takes the
        // mic listening is trying to open again.
        let loan = INPUT.lend(self.device_id.as_ref());
        let mut mic = MicWatch::new(self.live.session);
        let mut dropped = Dropped::new(&self.provider);
        let mut frame_count: u64 = 0;

        while self.live.active.load(Ordering::SeqCst) {
            let config = AudioConfig {
                device_id: self.device_id.clone(),
                gain: self.mic_gain.clone(),
            };
            let (frames_tx, frames) = crossbeam_channel::bounded::<AudioFrame>(64);
            device_lost.store(false, Ordering::SeqCst);

            match hark_audio::capture::start(config, frames_tx, device_lost.clone()) {
                Ok(capture) => {
                    log::info!("Audio capture started on fanout thread");
                    self.read(
                        &loan,
                        &frames,
                        &device_lost,
                        &mut mic,
                        &mut dropped,
                        &mut frame_count,
                    );
                    // Ends the cpal stream, on the thread that made it.
                    capture.stop();
                }
                Err(e) => {
                    if self.mic_lost(&mut mic) {
                        log::warn!("[AUDIO] Source unavailable: {e}. Waiting for reconnect");
                    }
                    pause_before_retry(
                        &mut dropped,
                        &|said| self.say(said),
                        Duration::from_millis(750),
                    );
                }
            }
        }

        // Loss told after the stop shows as the stopped session's, like a late final.
        tell_at_stop(&mut dropped, &|said| self.say(said));
        log::info!("Audio capture stopped on fanout thread");
    }

    /// Passes one capture's frames on, until its device is lost or a stop is requested.
    fn read(
        &self,
        loan: &Loan<'_>,
        frames: &crossbeam_channel::Receiver<AudioFrame>,
        device_lost: &AtomicBool,
        mic: &mut MicWatch,
        dropped: &mut Dropped,
        frame_count: &mut u64,
    ) {
        let mut reading = Reading::new();
        while self.live.active.load(Ordering::SeqCst) {
            let on_frame = |frame: &AudioFrame| {
                *frame_count += 1;
                loan.offer(frame);
                if let Some(back) = mic.frame() {
                    log::info!("[AUDIO] Source recovered, frames arriving");
                    let _ = self.app.emit(EVENT_AUDIO_SOURCE_RECOVERED, back);
                }
                // Emit a level on every 4th frame to throttle audio_level events.
                if frame_count.is_multiple_of(4) {
                    let level = hark_audio::meter::compute_level(&frame.samples);
                    self.level(level.rms, level.peak);
                }
            };
            let pumped = pump(
                frames,
                Duration::from_millis(100),
                &self.audio_tx,
                &mut reading,
                dropped,
                on_frame,
                &|said| self.say(said),
            );
            // The capture's sender was dropped, so rebuild, or a stop came during the wait,
            // so end without calling the mic lost.
            if pumped == Pumped::Closed || !self.live.active.load(Ordering::SeqCst) {
                return;
            }

            // Two loss signals: cpal's err_fn fired, or the mic went quiet.
            let errored = device_lost.load(Ordering::SeqCst);
            if errored || pumped == Pumped::MicQuiet {
                log::warn!(
                    "[AUDIO] Source lost (err_flag={errored}, silent_for={:?}), dropping capture",
                    reading.last_frame_at.elapsed()
                );
                self.mic_lost(mic);
                return;
            }
        }
    }

    /// Tells the frontend the mic is gone, the first time only, and says if it did.
    fn mic_lost(&self, mic: &mut MicWatch) -> bool {
        let Some(lost) = mic.lose() else { return false };
        let _ = self.app.emit(EVENT_AUDIO_SOURCE_LOST, lost);
        // Zero the level meter so the UI shows the gap.
        self.level(0.0, 0.0);
        true
    }

    fn level(&self, rms: f32, peak: f32) {
        let payload = AudioLevelPayload { rms, peak };
        emit_tagged(&self.app, EVENT_AUDIO_LEVEL, self.live.session, payload);
    }

    /// Lost speech, not a broken connection, so it is a missed notice and leaves the
    /// status alone.
    fn say(&self, said: String) {
        emit_tagged(&self.app, "stt_missed", self.live.session, said);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mic_is_back_only_once_a_frame_arrives() {
        let mut mic = MicWatch::new(1);
        assert!(
            mic.frame().is_none(),
            "frames before any loss report nothing"
        );
        assert!(mic.lose().is_some(), "the first loss is reported");
        // Capture reopens but stays silent, then is dropped again. No new
        // loss is reported, and nothing said the mic was back.
        assert!(mic.lose().is_none());
        assert!(
            mic.frame().is_some(),
            "the first frame after the loss reports the mic back"
        );
        assert!(mic.frame().is_none());
        assert!(mic.lose().is_some(), "a later loss is reported again");
    }

    #[test]
    fn mic_lost_and_back_carry_the_run_session_once_each() {
        let mut mic = MicWatch::new(6);
        // Back without a loss says nothing.
        assert_eq!(mic.frame(), None);
        assert_eq!(
            mic.lose(),
            Some(Tagged {
                session: 6,
                data: ()
            })
        );
        // The capture retries while the mic is gone, and says it once.
        assert_eq!(mic.lose(), None);
        assert_eq!(
            mic.frame(),
            Some(Tagged {
                session: 6,
                data: ()
            })
        );
        assert_eq!(mic.frame(), None);
        let json = serde_json::to_value(MicWatch::new(8).lose()).unwrap();
        assert_eq!(json, serde_json::json!({ "session": 8, "data": null }));
    }
}
