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
mod tests {
    use super::*;

    fn frame_at(level: f32) -> AudioFrame {
        AudioFrame {
            samples: std::array::from_fn(|i| if i % 2 == 0 { level } else { -level }),
            timestamp_ms: 0,
        }
    }

    /// Feeds `ms` of frames 20 ms apart, from `from` ms after `start`. Each is turned away by
    /// a full channel, as a voice at 0.05, when `lose` holds. Returns each notice and its ms.
    fn run(
        dropped: &mut Dropped,
        start: Instant,
        from: u64,
        ms: u64,
        lose: bool,
    ) -> Vec<(u64, String)> {
        let voice = frame_at(0.05);
        (from..from + ms)
            .step_by(20)
            .filter_map(|at| {
                let now = start + Duration::from_millis(at);
                Some((at, dropped.frame(0, lose.then_some(&voice), now)?))
            })
            .collect()
    }

    #[test]
    fn one_stall_is_told_once_when_it_ends_with_how_long_it_was() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(run(&mut dropped, start, 0, 5000, true), []);
        let told = run(&mut dropped, start, 5000, 5000, false);
        assert_eq!(told, [(6980, audio_behind(true, 5000))]);
        assert!(told[0].1.contains("about 5 seconds"), "{}", told[0].1);
    }

    #[test]
    fn a_loss_that_never_stops_is_told_after_ten_seconds_then_each_minute_with_its_length() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let told = run(&mut dropped, start, 0, 180_000, true);
        let said = |at: u64| (at, audio_behind(true, at));
        assert_eq!(told, [said(10_000), said(70_000), said(130_000)]);
        assert_eq!(
            dropped.tell(),
            Some(audio_behind(true, 180_000)),
            "the whole stall at stop"
        );
    }

    /// Skips `ms` once every `every_ms` for `count` times, with frames in between, and
    /// returns each notice and its ms.
    fn skip_every(dropped: &mut Dropped, every_ms: u64, ms: u64, count: u64) -> Vec<(u64, String)> {
        let start = Instant::now();
        (0..count)
            .flat_map(|n| {
                let at = n * every_ms;
                let skip = dropped.frame(ms, None, start + Duration::from_millis(at));
                let after = run(dropped, start, at + 20, every_ms - 20, false);
                skip.map(|said| (at, said)).into_iter().chain(after)
            })
            .collect()
    }

    #[test]
    fn small_losses_a_minute_or_more_apart_add_up() {
        let mut dropped = Dropped::new("deepgram");
        // The capture skips 0.48 s once a minute: never one loss worth telling, but it adds up.
        // The first notice has 0.96 s. The next waits five minutes and has 2.4 s.
        let told = skip_every(&mut dropped, 60_000, 480, 7);
        let first = audio_behind(false, 960);
        assert_eq!(
            told,
            [(62_000, first), (362_000, audio_behind(false, 2400))]
        );
        assert_eq!(dropped.tell(), None, "nothing left at stop");
    }

    /// The seconds a list of notices add up to.
    fn seconds(told: &[(u64, String)]) -> u64 {
        told.iter()
            .map(|(_, said)| {
                said.split_whitespace()
                    .find_map(|w| w.parse::<u64>().ok())
                    .unwrap()
            })
            .sum()
    }

    #[test]
    fn a_trickle_is_told_every_few_minutes_with_what_it_added_up_to() {
        let mut dropped = Dropped::new("deepgram");
        // 0.16 s skipped every 20 s for 90 minutes is 43.2 s lost. No single loss is big, so
        // it is told once every five minutes, each time with what it came to.
        let told = skip_every(&mut dropped, 20_000, 160, 270);
        assert!(told.len() <= 18, "{} notices", told.len());
        assert!(
            told.windows(2).all(|pair| pair[1].0 - pair[0].0 >= 300_000),
            "{told:?}"
        );
        // Each notice rounds its 2.4 s down to 2, so the total reads a few seconds short.
        let rest = dropped
            .tell()
            .into_iter()
            .map(|said| (0, said))
            .collect::<Vec<_>>();
        let seconds = seconds(&told) + seconds(&rest);
        assert!((34..=43).contains(&seconds), "told {seconds} s of 43.2 s");
    }

    #[test]
    fn short_losses_close_together_are_told_within_a_minute_once_they_add_up() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(1500, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // Then 0.7 s every 5 s, each too short to tell soon on its own: 3 s gathers by 25 s.
        let told: Vec<(u64, String)> = (1..=16)
            .flat_map(|n| {
                let at = n * 5000;
                let skip = dropped.frame(700, None, start + Duration::from_millis(at));
                skip.map(|said| (at, said)).into_iter().chain(run(
                    &mut dropped,
                    start,
                    at + 20,
                    4980,
                    false,
                ))
            })
            .collect();
        assert_eq!(told.first().map(|(at, _)| *at), Some(62_000), "{told:?}");
        assert!(seconds(&told[..1]) >= 6, "{told:?}");
    }

    #[test]
    fn the_mic_is_lost_once_no_frame_has_come_for_two_seconds() {
        let (_capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut reading, mut dropped) = (Reading::new(), Dropped::new("deepgram"));
        let wait = Duration::from_millis(10);
        let mut quiet_for = |ms| {
            let last = Instant::now()
                .checked_sub(Duration::from_millis(ms))
                .unwrap();
            reading.last_frame_at = last;
            let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &|_| ());
            (pumped, last.elapsed())
        };
        // A busy machine can hold this thread up until the two seconds are over. That try
        // says nothing, so it goes again.
        let mut in_time = |ms| loop {
            let (pumped, by_then) = quiet_for(ms);
            if by_then < MIC_QUIET {
                return pumped;
            }
        };
        assert_eq!(in_time(0), Pumped::Quiet);
        assert_eq!(in_time(1900), Pumped::Quiet);
        assert_eq!(quiet_for(2100).0, Pumped::MicQuiet);
    }

    #[test]
    fn frames_that_arrive_while_a_notice_goes_out_keep_the_mic() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        reading.last_frame_at = Instant::now().checked_sub(Duration::from_secs(3)).unwrap();
        // The thread stalls telling the loss, and the capture's frames queue up meanwhile.
        let say = |_: String| capture.send(frame_at(0.05)).unwrap();
        let wait = Duration::from_millis(10);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(
            pumped,
            Pumped::Quiet,
            "a frame is waiting, so the mic is still here"
        );
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(pumped, Pumped::Frame);
    }

    #[test]
    fn a_held_up_thread_reads_its_queue_and_counts_what_the_capture_skipped() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(64);
        let (tx, _speech) = tokio::sync::mpsc::channel(128);
        let (mut reading, mut dropped) = (Reading::new(), Dropped::new("deepgram"));
        let stamped = |ms| AudioFrame {
            timestamp_ms: ms,
            ..frame_at(0.05)
        };
        // Held up 2.5 s: the capture filled the 1.28 s queue, then skipped 1.22 s.
        reading.last_frame_at = Instant::now()
            .checked_sub(Duration::from_millis(2500))
            .unwrap();
        (0..64).for_each(|n| capture.send(stamped(n * 20)).unwrap());
        assert!(
            capture.try_send(stamped(1280)).is_err(),
            "the queue is full"
        );
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let mut pump_once = || pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert!(
            (0..64).all(|_| pump_once() == Pumped::Frame),
            "the queue is read, not dropped"
        );
        capture.send(stamped(2500)).unwrap();
        assert_eq!(pump_once(), Pumped::Frame);
        assert_eq!(
            pump_once(),
            Pumped::Quiet,
            "a frame was just read, so the mic is still here"
        );
        let ended = Instant::now() + Duration::from_secs(3);
        assert_eq!(
            dropped.frame(0, None, ended),
            Some(audio_behind(false, 1220))
        );
    }

    #[test]
    fn a_later_notice_of_a_stall_keeps_what_its_first_notice_counted() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(dropped.frame(1500, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // 3.5 s more waits out the minute, then a 12 s stall begins.
        for n in 1..=5 {
            assert_eq!(
                dropped.frame(700, None, start + Duration::from_secs(n * 5)),
                None
            );
        }
        let mut told = run(&mut dropped, start, 62_000, 12_000, true);
        told.extend(run(&mut dropped, start, 74_000, 3000, false));
        let seconds: Vec<u64> = told
            .iter()
            .map(|(_, said)| seconds(&[(0, said.clone())]))
            .collect();
        assert_eq!(seconds, [14, 16], "{told:?}");
    }

    #[test]
    fn a_loss_under_a_second_waits_five_minutes_after_a_notice() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        assert_eq!(
            dropped.frame(500, None, start + Duration::from_secs(20)),
            None
        );
        assert_eq!(run(&mut dropped, start, 20_020, 280_000, false), []);
        let told = run(&mut dropped, start, 300_020, 4000, false);
        assert_eq!(told, [(302_000, audio_behind(false, 500))]);
    }

    /// Skips `ms` once every `every_ms` for ten minutes. Returns each notice and its ms, and
    /// what was left to tell at stop.
    fn ten_minutes_of(ms: u64, every_ms: u64) -> (Vec<(u64, String)>, u64) {
        let mut dropped = Dropped::new("deepgram");
        let told = skip_every(&mut dropped, every_ms, ms, 600_000 / every_ms);
        let rest = dropped.tell().map_or(0, |said| seconds(&[(0, said)]));
        (told, rest)
    }

    #[test]
    fn big_stalls_over_and_over_are_told_once_a_minute() {
        // 2 s every 4.1 s, 2 s every 10 s, and 1.2 s every 4.2 s, for ten minutes.
        let cases = [
            (2000, 4100, 292_000),
            (2000, 10_000, 120_000),
            (1200, 4200, 171_600),
        ];
        for (ms, every_ms, total_ms) in cases {
            let (told, rest) = ten_minutes_of(ms, every_ms);
            assert!(
                told.len() <= 11,
                "{ms} ms every {every_ms}: {} notices",
                told.len()
            );
            assert!(
                told.windows(2).all(|pair| pair[1].0 - pair[0].0 >= 60_000),
                "{told:?}"
            );
            let said = seconds(&told) + rest;
            assert!(
                said.abs_diff(total_ms / 1000) <= told.len() as u64,
                "{said} s of {total_ms}"
            );
        }
    }

    #[test]
    fn the_first_big_loss_after_a_quiet_minute_is_told_as_it_ends() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        let told = [
            dropped.frame(2000, None, start + Duration::from_secs(300)),
            run(&mut dropped, start, 300_020, 4000, false)
                .pop()
                .map(|(_, said)| said),
        ];
        assert_eq!(told, [None, Some(audio_behind(false, 2000))]);
    }

    #[test]
    fn a_second_lost_soon_after_a_notice_is_told_within_a_minute() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        // 1.9 s is lost at 10 s: told with the next minute, not after five.
        assert_eq!(
            dropped.frame(1900, None, start + Duration::from_secs(10)),
            None
        );
        let told = run(&mut dropped, start, 10_020, 60_000, false);
        assert_eq!(told, [(62_000, audio_behind(false, 1900))]);
    }

    #[test]
    fn a_second_and_a_half_after_a_long_stall_is_told_within_a_minute() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        let mut told = run(&mut dropped, start, 0, 30_000, true);
        told.extend(run(&mut dropped, start, 30_000, 3000, false));
        let last = told.last().map(|(at, _)| *at).unwrap();
        // The stall ended and was told at once. 1.5 s is lost 20 s later.
        assert_eq!(
            dropped.frame(1500, None, start + Duration::from_millis(last + 20_000)),
            None
        );
        let after = last + 20_020;
        let told = run(&mut dropped, start, after, 60_000, false);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(
            told[0].0 - last <= 62_000,
            "told {} ms after the stall",
            told[0].0 - last
        );
    }

    #[test]
    fn a_stall_just_over_ten_seconds_is_told_at_ten_and_in_full_as_it_ends() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let mut told = run(&mut dropped, start, 0, 12_000, true);
        told.extend(run(&mut dropped, start, 12_000, 3000, false));
        let at: Vec<u64> = told.iter().map(|(at, _)| *at).collect();
        assert_eq!(at, [10_000, 13_980], "{told:?}");
        // The second replaces the first in the island, so it gives the whole stall.
        assert!(told[1].1.contains("about 12 seconds"), "{}", told[1].1);
    }

    #[test]
    fn a_pause_inside_a_whisper_stall_does_not_split_it() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let room = frame_at(0.003);
        assert_eq!(run(&mut dropped, start, 0, 2000, true), []);
        // The preacher pauses for 3 s while the channel stays full.
        for at in (2000..5000).step_by(20) {
            let now = start + Duration::from_millis(at);
            assert_eq!(dropped.frame(0, Some(&room), now), None);
        }
        assert_eq!(run(&mut dropped, start, 5000, 2000, true), []);
        let told = run(&mut dropped, start, 7000, 3000, false);
        assert_eq!(told, [(8980, audio_behind(true, 4000))]);
    }

    #[test]
    fn a_big_loss_soon_after_a_notice_waits_for_the_minute_to_be_over() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        assert_eq!(run(&mut dropped, start, 20_000, 5000, true), []);
        assert_eq!(run(&mut dropped, start, 25_000, 30_000, false), []);
        let told = run(&mut dropped, start, 55_000, 10_000, false);
        assert_eq!(told, [(62_000, audio_behind(false, 5000))]);
    }

    #[test]
    fn a_long_stall_soon_after_a_notice_is_told_at_ten_seconds() {
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(run(&mut dropped, start, 20, 3000, false).len(), 1);
        let told = run(&mut dropped, start, 20_000, 15_000, true);
        assert_eq!(told.first().map(|(at, _)| *at), Some(30_000), "{told:?}");
    }

    #[test]
    fn seconds_lost_are_rounded_to_the_nearest_and_never_zero() {
        assert!(audio_behind(false, 300).contains("about 1 second of the sermon was lost"));
        assert!(audio_behind(false, 1020).contains("about 1 second of the sermon was lost"));
        assert!(audio_behind(false, 1500).contains("about 2 seconds of the sermon were lost"));
        assert!(audio_behind(true, 1499).contains("about 1 second of the sermon wasn't"));
    }

    #[test]
    fn a_dropped_breath_or_room_tone_is_not_told() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        let room = frame_at(0.003);
        for at in 0..3000 {
            let now = start + Duration::from_millis(at * 20);
            assert_eq!(dropped.frame(0, Some(&room), now), None);
        }
        assert_eq!(
            run(&mut dropped, start, 60_000, 480, true),
            [],
            "0.48 s is a breath"
        );
        assert_eq!(run(&mut dropped, start, 60_480, 3000, false), []);
        assert_eq!(dropped.tell(), None, "nor told at stop");
        // One more frame makes 0.5 s, told once it ends.
        let told = run(&mut dropped, start, 70_000, 20, true);
        assert_eq!(
            [told, run(&mut dropped, start, 70_020, 3000, false)]
                .concat()
                .len(),
            1
        );
    }

    #[test]
    fn everything_deepgram_turns_away_counts() {
        // Deepgram's channel fills only after a 10 s stall, worth telling whatever it held.
        let silence = frame_at(0.0);
        let told = |provider| {
            let start = Instant::now();
            let mut dropped = Dropped::new(provider);
            for at in 0..25 {
                let _ = dropped.frame(0, Some(&silence), start + Duration::from_millis(at * 20));
            }
            run(&mut dropped, start, 500, 3000, false).len()
        };
        assert_eq!(told("deepgram"), 1);
        assert_eq!(
            told("whisper"),
            0,
            "Whisper's gate would have dropped it anyway"
        );
    }

    #[test]
    fn a_small_loss_still_waiting_is_told_when_listening_stops() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        assert_eq!(run(&mut dropped, start, 0, 1000, true), []);
        assert_eq!(run(&mut dropped, start, 1000, 3000, false).len(), 1);
        // 1 s more is lost soon after, which waits, then the operator stops.
        assert_eq!(run(&mut dropped, start, 10_000, 1000, true), []);
        assert_eq!(run(&mut dropped, start, 11_000, 3000, false), []);
        assert_eq!(dropped.tell(), Some(audio_behind(true, 1000)));
        assert_eq!(dropped.tell(), None, "told once");
    }

    #[test]
    fn the_advice_follows_the_larger_cause() {
        let start = Instant::now();
        let mut dropped = Dropped::new("whisper");
        // A little speech next to a long capture skip blames the busy computer, not the model.
        assert_eq!(run(&mut dropped, start, 0, 20, true), []);
        assert_eq!(
            dropped.frame(2000, None, start + Duration::from_millis(20)),
            None
        );
        let told = run(&mut dropped, start, 40, 3000, false);
        assert_eq!(told, [(2020, audio_behind(false, 2020))]);
    }

    #[test]
    fn forwarding_counts_turned_away_and_skipped_audio() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut dropped = Dropped::new("deepgram");
        let mut next_ms = 0;
        let start = Instant::now();
        let mut send = |at_ms| {
            let frame = AudioFrame {
                timestamp_ms: at_ms,
                ..frame_at(0.05)
            };
            forward(
                &tx,
                &mut next_ms,
                &mut dropped,
                frame,
                start + Duration::from_millis(at_ms),
            )
        };
        // The first frame fills the channel and the next 24 are turned away: 0.48 s. Then
        // the capture skips 1.5 s, and the frame after the gap is turned away too.
        assert_eq!((0..25).filter_map(|n| send(n * 20)).count(), 0);
        assert_eq!(send(2000), None, "still going");
        assert_eq!(dropped.tell(), Some(audio_behind(false, 2000)));
        assert_eq!(rx.try_recv().map(|frame| frame.timestamp_ms), Ok(0));
    }

    #[test]
    fn a_jump_in_the_capture_clock_is_audio_lost() {
        let mut next = 0;
        let gaps: Vec<u64> = [0, 20, 40, 100, 120]
            .iter()
            .map(|&at| capture_gap(&mut next, at))
            .collect();
        assert_eq!(gaps, [0, 0, 0, 40, 0]);
        // Frames the capture skipped are gone whatever they held, so a long gap is told.
        let start = Instant::now();
        let mut dropped = Dropped::new("deepgram");
        assert_eq!(dropped.frame(600, None, start), None);
        assert_eq!(
            run(&mut dropped, start, 20, 3000, false),
            [(2000, audio_behind(false, 600))]
        );
    }

    /// A loss that has already ended, told or not: 1.5 s skipped 5 s ago.
    fn ended_loss() -> Dropped {
        let mut dropped = Dropped::new("deepgram");
        let ago = Instant::now().checked_sub(Duration::from_secs(5)).unwrap();
        assert_eq!(dropped.frame(1500, None, ago), None);
        dropped
    }

    #[test]
    fn a_loss_that_ended_is_told_while_no_frames_arrive() {
        let (_capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(pumped, Pumped::Quiet);
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &say);
        assert_eq!(
            (pumped, said.borrow().len()),
            (Pumped::Quiet, 1),
            "told once"
        );
    }

    #[test]
    fn a_frame_is_seen_then_forwarded_and_a_dropped_sender_reports_closed() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, mut speech) = tokio::sync::mpsc::channel(4);
        let (mut dropped, mut reading) = (ended_loss(), Reading::new());
        let wait = Duration::from_millis(10);
        capture.send(frame_at(0.05)).unwrap();
        let seen = std::cell::Cell::new(false);
        let on_frame = |_: &AudioFrame| seen.set(true);
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, on_frame, &say);
        assert_eq!((pumped, seen.get()), (Pumped::Frame, true));
        assert_eq!(
            *said.borrow(),
            [audio_behind(false, 1500)],
            "a frame tells an ended loss"
        );
        assert!(
            speech.try_recv().is_ok(),
            "the frame went on to the provider"
        );
        drop(capture);
        let pumped = pump(&rx, wait, &tx, &mut reading, &mut dropped, |_| (), &|_| ());
        assert_eq!(pumped, Pumped::Closed);
    }

    #[test]
    fn loss_still_waiting_when_the_capture_closes_is_told_at_stop() {
        let (capture, rx) = crossbeam_channel::bounded::<AudioFrame>(4);
        let (tx, _speech) = tokio::sync::mpsc::channel(4);
        let now = Instant::now();
        let ago = |secs| now.checked_sub(Duration::from_secs(secs)).unwrap();
        let mut dropped = Dropped::new("deepgram");
        // A notice went out 3 s ago, so this 1.5 s, lost 1 s ago, waits for the minute.
        assert_eq!(dropped.frame(600, None, ago(5)), None);
        assert!(dropped.frame(0, None, ago(3)).is_some());
        assert_eq!(dropped.frame(1500, None, ago(1)), None);
        drop(capture);
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let wait = Duration::from_millis(10);
        let pumped = pump(
            &rx,
            wait,
            &tx,
            &mut Reading::new(),
            &mut dropped,
            |_| (),
            &say,
        );
        assert_eq!((pumped, said.borrow().len()), (Pumped::Closed, 0));
        tell_at_stop(&mut dropped, &say);
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
    }

    #[test]
    fn a_loss_that_ended_is_told_while_capture_is_being_rebuilt() {
        let said = std::cell::RefCell::new(Vec::new());
        let say = |text: String| said.borrow_mut().push(text);
        let mut dropped = ended_loss();
        pause_before_retry(&mut dropped, &say, Duration::from_millis(1));
        assert_eq!(*said.borrow(), [audio_behind(false, 1500)]);
    }

    #[test]
    fn falling_behind_gives_advice_that_fits_the_provider() {
        let start = Instant::now();
        let told = |provider: &str, lose: bool| {
            let mut dropped = Dropped::new(provider);
            if !lose {
                assert_eq!(dropped.frame(600, None, start), None);
            }
            let mut said = run(&mut dropped, start, 0, 1000, lose);
            said.extend(run(&mut dropped, start, 1000, 3000, false));
            assert_eq!(said.len(), 1, "{provider}: {said:?}");
            said.remove(0).1
        };
        // Whisper's full channel means the model is too slow.
        assert!(told("whisper", true).contains("smaller model"));
        // Deepgram's reader never waits on the network, so its full channel, like a capture
        // skip for either provider, means a busy computer.
        let said = told("deepgram", true);
        assert!(
            said.contains("too busy") && !said.contains("internet"),
            "{said}"
        );
        for provider in ["whisper", "deepgram"] {
            let said = told(provider, false);
            assert!(said.contains("too busy"), "{provider}: {said}");
            assert!(
                !said.contains("internet") && !said.contains("model"),
                "{provider}"
            );
        }
    }
}
