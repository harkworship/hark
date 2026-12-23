//! Speech that never reached the provider: how it is counted, and when the operator is told.

use std::time::{Duration, Instant};

use hark_audio::AudioFrame;
use tokio::sync::mpsc::error::TrySendError;

/// What the operator hears when audio was lost, and how much. Whisper falls behind when the
/// model is too slow, so it is told to pick a smaller one. Anything else means this computer
/// was too busy: the capture was read late, or Deepgram's reader fell 10 s behind, which its
/// socket writes, given up after 4 s, cannot cause alone. To the nearest second, at least one.
fn audio_behind(whisper_fell_behind: bool, lost_ms: u64) -> String {
    let seconds = ((lost_ms + 500) / 1000).max(1);
    let (unit, was) = if seconds == 1 {
        ("second", "was")
    } else {
        ("seconds", "were")
    };
    if whisper_fell_behind {
        // Whisper reads nothing while a start waits for the last session's worker, so a
        // start can lose speech too.
        format!(
            "Whisper could not keep up, so about {seconds} {unit} of the sermon {was}n't \
             transcribed. It was still starting, or this computer is too slow for this model. \
             If it happens again, close other programs or choose a smaller model in Settings."
        )
    } else {
        format!(
            "This computer was too busy to keep up with the mic, so about {seconds} {unit} of \
             the sermon {was} lost. If it happens again, close other programs."
        )
    }
}

/// Less lost than this is a breath or a pause, not worth stopping the operator for. It is
/// kept, never forgotten, so small losses add up until they are worth telling.
const LOST_WORTH_TELLING_MS: u64 = 500;

/// A loss this long, about a spoken reference, is told within a minute of ending. Shorter
/// ones wait for the trickle rule below, so tiny losses don't nag...
const LOST_SOON_MS: u64 = 1000;

/// ...unless this much has gathered since the last notice, so many short losses close together
/// are told once a minute too. A slow trickle stays under it for five minutes.
const GATHERED_SOON_MS: u64 = 3000;

/// A loss has ended once nothing more is lost for this long, so one stall is one notice
/// that gives its whole length...
const LOSS_ENDED: Duration = Duration::from_secs(2);

/// ...or it is told once it has gone on this long, so a loss that never stops is still told.
const LOSS_TOO_LONG: Duration = Duration::from_secs(10);

/// At most one notice this often, bar the first of a stall that goes on and the rest of a
/// stall once it ends. Loss in between is kept and told once the minute is over.
const ONE_A_MINUTE: Duration = Duration::from_secs(60);

/// How long a loss under `LOST_SOON_MS` waits after a notice, so a trickle is told every few
/// minutes with what it added up to, not all service long. What waits is told at stop.
const TRICKLE_QUIET: Duration = Duration::from_secs(300);

/// Audio lost and not yet told: speech the full speech channel turned away, and frames the
/// capture skipped, which are gone and so count whatever they held. Deepgram's channel
/// fills only after a 10 s stall, so everything it turns away counts. Whisper's counts from
/// its own gate, since quieter audio is mostly dropped there anyway, but any frame turned
/// away keeps the stall going, so a pause in the preacher's speech doesn't split it.
pub(super) struct Dropped {
    whisper: bool,
    speech_ms: u64,
    skipped_ms: u64,
    /// When the current run of loss began, when audio was last lost, and whether this run
    /// has been told yet.
    run_began: Option<Instant>,
    last_lost: Option<Instant>,
    run_told: bool,
    /// What this run has lost so far, told or not.
    run_ms: u64,
    last_told: Option<Instant>,
}

impl Dropped {
    pub(super) fn new(provider: &str) -> Self {
        let whisper = provider == "whisper";
        Self {
            whisper,
            speech_ms: 0,
            skipped_ms: 0,
            run_began: None,
            last_lost: None,
            run_told: false,
            run_ms: 0,
            last_told: None,
        }
    }

    /// Counts one frame: the ms the capture skipped before it, and the frame itself if the
    /// full speech channel turned it away. Also called with neither while no frames arrive.
    /// Returns what to tell, once enough is lost, the loss has ended or gone on too long, and the
    /// last notice is far enough back.
    fn frame(
        &mut self,
        skipped_ms: u64,
        turned_away: Option<&AudioFrame>,
        now: Instant,
    ) -> Option<String> {
        if turned_away.is_some() || skipped_ms > 0 {
            let level = |frame: &AudioFrame| hark_audio::meter::compute_level(&frame.samples).rms;
            let voiced = turned_away
                .is_some_and(|frame| !self.whisper || level(frame) >= hark_stt::WHISPER_VOICE_RMS);
            let lost = if voiced { hark_audio::FRAME_MS } else { 0 };
            self.speech_ms += lost;
            self.skipped_ms += skipped_ms;
            if self
                .last_lost
                .is_none_or(|at| now.duration_since(at) >= LOSS_ENDED)
            {
                (self.run_began, self.run_told, self.run_ms) = (Some(now), false, 0);
            }
            self.run_ms += lost + skipped_ms;
            self.last_lost = Some(now);
        }
        let (Some(began), Some(last)) = (self.run_began, self.last_lost) else {
            return None;
        };
        let told_within = |quiet| {
            self.last_told
                .is_some_and(|at| now.duration_since(at) < quiet)
        };
        let tell = if now.duration_since(last) >= LOSS_ENDED {
            let soon =
                self.run_ms >= LOST_SOON_MS || self.speech_ms + self.skipped_ms >= GATHERED_SOON_MS;
            let quiet = if soon { ONE_A_MINUTE } else { TRICKLE_QUIET };
            self.run_told || !told_within(quiet)
        } else {
            now.duration_since(began) >= LOSS_TOO_LONG
                && !(self.run_told && told_within(ONE_A_MINUTE))
        };
        if !tell {
            return None;
        }
        let said = self.tell()?;
        (self.last_told, self.run_told) = (Some(now), true);
        Some(said)
    }

    /// What to tell of the loss not yet told, once it is worth telling, and clears it. Also
    /// called when listening stops, so loss still waiting is said.
    fn tell(&mut self) -> Option<String> {
        let (speech, skipped) = (self.speech_ms, self.skipped_ms);
        if speech + skipped < LOST_WORTH_TELLING_MS {
            return None;
        }
        log::warn!(
            "[AUDIO] Lost {speech} ms of speech to a full channel and {skipped} ms of audio \
             the capture skipped"
        );
        (self.speech_ms, self.skipped_ms) = (0, 0);
        // A later notice of a stall already told replaces the first in the island, so it gives
        // all it and the first counted.
        let lost = if self.run_told {
            self.run_ms
        } else {
            speech + skipped
        };
        // Later notices of this run add to what this one counted, loss from before it included.
        self.run_ms = lost;
        Some(audio_behind(self.whisper && speech > skipped, lost))
    }
}

/// Sends one frame on to the provider, and counts what the capture skipped before it and
/// what the full channel turned away. Returns what to tell the operator, if anything.
fn forward(
    tx: &tokio::sync::mpsc::Sender<AudioFrame>,
    next_ms: &mut u64,
    dropped: &mut Dropped,
    frame: AudioFrame,
    now: Instant,
) -> Option<String> {
    let skipped_ms = capture_gap(next_ms, frame.timestamp_ms);
    let turned_away = match tx.try_send(frame) {
        Err(TrySendError::Full(frame)) => Some(frame),
        _ => None,
    };
    dropped.frame(skipped_ms, turned_away.as_ref(), now)
}

/// With no frame read for this long and none waiting, the mic is taken as lost: some platforms
/// stop sending frames without an error.
const MIC_QUIET: Duration = Duration::from_secs(2);

/// One capture's reading: the capture clock expected next, and when a frame was last read.
pub(super) struct Reading {
    next_ms: u64,
    pub(super) last_frame_at: Instant,
}

impl Reading {
    pub(super) fn new() -> Self {
        Self {
            next_ms: 0,
            last_frame_at: Instant::now(),
        }
    }
}

/// What one `pump` saw.
#[derive(Debug, PartialEq)]
pub(super) enum Pumped {
    Frame,
    Quiet,
    /// Nothing read for `MIC_QUIET` and nothing waiting.
    MicQuiet,
    /// The capture's sender is gone.
    Closed,
}

/// Waits up to `wait` for one frame. `on_frame` sees it first (level, mic watch), then it is
/// forwarded. With none, a loss that ended is still told. Notices go to `say`. The mic counts
/// as quiet only once the queue is empty: frames waiting mean this thread was held up, not the
/// mic, so they are read and what the capture skipped meanwhile counts as lost speech.
pub(super) fn pump(
    rx: &crossbeam_channel::Receiver<AudioFrame>,
    wait: Duration,
    tx: &tokio::sync::mpsc::Sender<AudioFrame>,
    reading: &mut Reading,
    dropped: &mut Dropped,
    on_frame: impl FnOnce(&AudioFrame),
    say: &dyn Fn(String),
) -> Pumped {
    match rx.recv_timeout(wait) {
        Ok(frame) => {
            reading.last_frame_at = Instant::now();
            on_frame(&frame);
            say_if(
                forward(tx, &mut reading.next_ms, dropped, frame, Instant::now()),
                say,
            );
            Pumped::Frame
        }
        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
            say_if(dropped.frame(0, None, Instant::now()), say);
            // Frames that came while the notice went out mean this thread was held up.
            if reading.last_frame_at.elapsed() > MIC_QUIET && rx.is_empty() {
                Pumped::MicQuiet
            } else {
                Pumped::Quiet
            }
        }
        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => Pumped::Closed,
    }
}

/// Waits before capture is opened again. A loss that ended is told meanwhile, since no frames
/// arrive to tell it.
pub(super) fn pause_before_retry(dropped: &mut Dropped, say: &dyn Fn(String), pause: Duration) {
    say_if(dropped.frame(0, None, Instant::now()), say);
    std::thread::sleep(pause);
}

/// Tells what is still waiting, as listening stops.
pub(super) fn tell_at_stop(dropped: &mut Dropped, say: &dyn Fn(String)) {
    say_if(dropped.tell(), say);
}

fn say_if(said: Option<String>, say: &dyn Fn(String)) {
    if let Some(said) = said {
        say(said);
    }
}

/// How many ms of frames the capture dropped before `at`. Its clock counts every frame it
/// made, sent or not, so a jump means the fan-out fell behind and the capture's queue was
/// full.
fn capture_gap(next_ms: &mut u64, at: u64) -> u64 {
    let gap = at.saturating_sub(*next_ms);
    *next_ms = at + hark_audio::FRAME_MS;
    gap
}

#[cfg(test)]
mod tests;
