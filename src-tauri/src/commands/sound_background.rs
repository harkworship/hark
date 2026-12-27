//! Follows how loud the music is, for the background that moves with it.
//! No sound is kept, and none leaves the computer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use hark_audio::music::{MusicLevel, MusicLevels};
use hark_audio::{AudioConfig, AudioFrame, Gain};
use tauri::{AppHandle, Emitter, Runtime};

use crate::shared_input::{Seat, INPUT};
use crate::state::lock_or_recover;

/// How loud the music is, about 25 times a second while it is heard.
const EVENT_LEVEL: &str = "sound_level";
/// No sound comes from the input. Carries the window's id for the run.
const EVENT_LOST: &str = "sound_input_lost";
/// Sound comes again, after a loss.
const EVENT_BACK: &str = "sound_input_back";

/// An input sends frames even in silence, so this long without one is a loss.
/// Bluetooth can take two seconds to open.
const LOST_AFTER: Duration = Duration::from_secs(3);
const REOPEN_AFTER: Duration = Duration::from_secs(1);
const WAIT: Duration = Duration::from_millis(100);

/// The stop flag of the run that follows the music, if one does.
static RUN: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

/// Follow the music on `device_id`, or on the computer's own input without
/// one. This ends the run before. `run` is the window's id for this one.
#[tauri::command]
pub fn start_sound_levels<R: Runtime>(
    app: AppHandle<R>,
    device_id: Option<String>,
    run: u64,
) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(before) = lock_or_recover(&RUN).replace(stop.clone()) {
        before.store(true, Ordering::SeqCst);
    }
    // The capture is not Send, so it lives and dies on this thread.
    std::thread::Builder::new()
        .name("sound-levels".into())
        .spawn(move || {
            follow(device_id.as_ref(), &stop, &|said| {
                // A run that was stopped or replaced has nothing more to say.
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                let _ = match said {
                    Said::Level(level) => app.emit(EVENT_LEVEL, level),
                    Said::Lost => app.emit(EVENT_LOST, run),
                    Said::Back => app.emit(EVENT_BACK, run),
                };
            });
        })
        .map(|_| ())
        .map_err(|e| format!("Couldn't follow the music: {e}"))
}

/// Stop following the music, and close the input.
#[tauri::command]
pub fn stop_sound_levels() {
    if let Some(stop) = lock_or_recover(&RUN).take() {
        stop.store(true, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Said {
    Level(MusicLevel),
    Lost,
    Back,
}

/// What one run has heard so far.
struct Hearing<'a> {
    levels: MusicLevels,
    last_frame: Instant,
    lost: bool,
    still: bool,
    say: &'a dyn Fn(Said),
}

impl<'a> Hearing<'a> {
    fn new(now: Instant, say: &'a dyn Fn(Said)) -> Self {
        Self {
            levels: MusicLevels::new(),
            last_frame: now,
            lost: false,
            still: false,
            say,
        }
    }

    fn frame(&mut self, frame: &AudioFrame, now: Instant) {
        self.last_frame = now;
        if std::mem::take(&mut self.lost) {
            (self.say)(Said::Back);
        }
        let Some(level) = self.levels.push(frame) else {
            return;
        };
        // Silence is said once, so a quiet hall costs the screen nothing.
        let still = level == MusicLevel::default();
        if !still || !self.still {
            (self.say)(Said::Level(level));
        }
        self.still = still;
    }

    /// No frame came. Says so once it has lasted, and settles the background.
    fn nothing(&mut self, now: Instant) {
        if !self.lost && now.duration_since(self.last_frame) >= LOST_AFTER {
            self.lost = true;
            self.still = true;
            (self.say)(Said::Level(MusicLevel::default()));
            (self.say)(Said::Lost);
        }
    }
}

/// Follows the music until `stop`, through whoever lends the input or by
/// opening it, and opens it again when it drops. It never moves to another input.
fn follow(device: Option<&String>, stop: &AtomicBool, say: &dyn Fn(Said)) {
    let (tx, rx) = crossbeam_channel::bounded::<AudioFrame>(8);
    let seat = INPUT.sit(device.cloned(), tx.clone());
    let mut hearing = Hearing::new(Instant::now(), say);
    while !stop.load(Ordering::SeqCst) {
        if !seat.claim() {
            hear(&rx, &mut hearing, WAIT);
            continue;
        }
        let dropped = Arc::new(AtomicBool::new(false));
        let config = AudioConfig {
            device_id: device.cloned(),
            gain: Gain::default(),
        };
        match hark_audio::capture::start(config, tx.clone(), dropped.clone()) {
            Ok(capture) => {
                let opened = Instant::now();
                while keep_open(stop, &dropped, &seat, opened.max(hearing.last_frame)) {
                    hear(&rx, &mut hearing, WAIT);
                }
                capture.stop();
            }
            Err(e) => log::warn!("[SOUND] The music input could not open: {e}"),
        }
        seat.let_go();
        let retry = Instant::now() + REOPEN_AFTER;
        while !stop.load(Ordering::SeqCst) && !seat.lent() && Instant::now() < retry {
            hear(&rx, &mut hearing, WAIT);
        }
    }
}

fn keep_open(stop: &AtomicBool, dropped: &AtomicBool, seat: &Seat<'_>, heard: Instant) -> bool {
    !stop.load(Ordering::SeqCst)
        && !dropped.load(Ordering::SeqCst)
        && !seat.lent()
        && heard.elapsed() < LOST_AFTER
}

fn hear(rx: &crossbeam_channel::Receiver<AudioFrame>, hearing: &mut Hearing<'_>, wait: Duration) {
    match rx.recv_timeout(wait) {
        Ok(frame) => hearing.frame(&frame, Instant::now()),
        Err(_) => hearing.nothing(Instant::now()),
    }
}

#[cfg(test)]
mod tests {
    use super::{Hearing, Said, LOST_AFTER};
    use hark_audio::music::MusicLevel;
    use hark_audio::{AudioFrame, FRAME_SAMPLES};
    use std::cell::RefCell;
    use std::time::{Duration, Instant};

    fn frame(loudness: f32) -> AudioFrame {
        let mut samples = [loudness; FRAME_SAMPLES];
        for sample in samples.iter_mut().step_by(2) {
            *sample = -loudness;
        }
        AudioFrame {
            samples,
            timestamp_ms: 0,
        }
    }

    #[test]
    fn a_lost_input_is_told_once_and_is_back_with_a_real_frame() {
        let said = RefCell::new(Vec::new());
        let say = |s| said.borrow_mut().push(s);
        let start = Instant::now();
        let mut hearing = Hearing::new(start, &say);
        hearing.nothing(start + Duration::from_secs(1));
        assert!(said.borrow().is_empty());
        hearing.nothing(start + LOST_AFTER);
        hearing.nothing(start + LOST_AFTER * 2);
        assert_eq!(
            said.take(),
            [Said::Level(MusicLevel::default()), Said::Lost]
        );
        hearing.frame(&frame(0.0), start + LOST_AFTER * 3);
        assert_eq!(said.take(), [Said::Back]);
    }

    #[test]
    fn silence_is_said_once_and_music_every_time() {
        let said = RefCell::new(Vec::new());
        let say = |s| said.borrow_mut().push(s);
        let now = Instant::now();
        let mut hearing = Hearing::new(now, &say);
        for _ in 0..6 {
            hearing.frame(&frame(0.0), now);
        }
        assert_eq!(said.take().len(), 1);
        for _ in 0..6 {
            hearing.frame(&frame(0.2), now);
        }
        assert_eq!(said.take().len(), 3);
    }
}
