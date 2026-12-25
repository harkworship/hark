//! The live picture for operator phones.
//!
//! While at least one operator phone is connected, this takes a small JPEG of
//! the main screen about once a second and hands it to the phone server's hub.
//! With nobody watching it does nothing at all. A still verse costs one send,
//! because a frame that matches the last one is not new.
//!
//! Phones must never show a picture from the wrong side of a change, so
//! nothing is taken while the screen is blanked, a change gets time to draw
//! before it is taken, a frame taken while the screen changed is thrown away,
//! and the first frame after a change is always sent, even if it looks the
//! same. Each frame carries the `screen_rev` it was taken at, and a phone
//! shows it only while its status has that `screen_rev` too.

#![cfg_attr(
    not(any(target_os = "linux", windows)),
    allow(
        dead_code,
        reason = "nothing here takes a picture on the Mac yet, so the parts for it are unused there"
    )
)]

use std::collections::hash_map::DefaultHasher;
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use hark_api::{Hub, PictureUpdate};
use tauri::{AppHandle, Runtime};
use tokio::sync::watch;
use tokio::time::{interval, timeout, MissedTickBehavior};

/// How often a picture is taken while someone watches.
pub const EVERY: Duration = Duration::from_secs(1);
/// A capture that has not come back by then counts as failed, so one stuck
/// webview can't hold the loop forever.
const GIVE_UP: Duration = Duration::from_secs(5);
/// Width of the picture sent to phones. The screen's aspect is kept.
pub const WIDTH: u32 = 720;
/// JPEG quality, 0 to 100. Words stay readable on a phone at 60.
pub const QUALITY: u8 = 60;
/// Time for the screen window to start drawing a change before it is taken.
/// A frame caught in a fade after that still shows the right item.
const SETTLE: Duration = Duration::from_millis(300);
/// The window shown on the room's screen.
const SCREEN: &str = crate::commands::live_output::LIVE_LABEL;

/// What one capture found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Capture {
    /// The main screen window is not open.
    Closed,
    /// A JPEG of what it shows.
    Frame(Vec<u8>),
}

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("the screen window gave no picture: {0}")]
    Window(String),
    #[error("could not scale or save the picture: {0}")]
    Encode(String),
    #[error("taking a picture of the screen is not supported on this system")]
    #[allow(dead_code, reason = "only a system with no way to take a picture says it")]
    Unsupported,
}

pub type CaptureFuture<'a> = Pin<Box<dyn Future<Output = Result<Capture, CaptureError>> + Send + 'a>>;

/// Takes a picture of the main screen. A trait so the loop can be tested with
/// a fake one.
pub trait Capturer: Send + Sync + 'static {
    fn capture(&self) -> CaptureFuture<'_>;
}

/// Where the loop puts what it finds. The hub in the app, a recorder in tests.
pub trait Stage: Send + Sync + 'static {
    /// `None` drops the picture, because nobody is watching any more.
    fn publish(&self, update: Option<PictureUpdate>);
    /// The phone server has stopped for good.
    fn stopped(&self) -> bool;
    /// Whether the screen is blanked, and its `screen_rev`, which changes on
    /// every change, Blank included.
    fn screen(&self) -> (bool, u64);
}

impl Stage for Hub {
    fn publish(&self, update: Option<PictureUpdate>) {
        match update {
            Some(update) => {
                self.set_picture(update);
            }
            None => self.clear_picture(),
        }
    }

    fn stopped(&self) -> bool {
        self.is_stopped()
    }

    fn screen(&self) -> (bool, u64) {
        self.screen_state()
    }
}

/// The capturer for this system's webview.
pub fn screen_capturer<R: Runtime>(app: AppHandle<R>) -> Arc<dyn Capturer> {
    Arc::new(platform::Screen::new(app))
}

/// What was last handed to the stage, so the same thing is not sent twice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sent {
    Nothing,
    Frame(u64),
    Closed,
    Failed,
}

fn fingerprint(bytes: &[u8]) -> u64 {
    // The std hasher with its fixed keys. It only has to tell frames apart.
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Run until the sender of `operators` is gone. Idle (no timer, no capture)
/// while the count is 0.
pub async fn run(
    mut operators: watch::Receiver<u32>,
    stage: Arc<dyn Stage>,
    capturer: Arc<dyn Capturer>,
    every: Duration,
) {
    loop {
        if operators.wait_for(|n| *n > 0).await.is_err() || stage.stopped() {
            return;
        }
        let alive = watch_screen(&mut operators, &*stage, &*capturer, every).await;
        stage.publish(None);
        if !alive {
            return;
        }
    }
}

/// Take pictures while an operator is there. Returns false when the count's
/// sender is gone, true when the last operator left.
async fn watch_screen(
    operators: &mut watch::Receiver<u32>,
    stage: &dyn Stage,
    capturer: &dyn Capturer,
    every: Duration,
) -> bool {
    let mut tick = interval(every);
    // A slow capture never queues ticks up behind it.
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut sent = Sent::Nothing;
    let mut rev = None;
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
        }
        let (blanked, now) = stage.screen();
        if blanked {
            // The room sees black and phones show the words. The first frame
            // after Blank is sent whatever it looks like.
            sent = Sent::Nothing;
            rev = Some(now);
            continue;
        }
        if rev != Some(now) {
            let first = rev.is_none();
            rev = Some(now);
            sent = Sent::Nothing;
            if !first {
                tokio::select! {
                    () = tokio::time::sleep(SETTLE) => {}
                    gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
                }
                if stage.screen() != (false, now) {
                    continue;
                }
            }
        }
        // The capture is awaited here, so two can never overlap. The last
        // operator leaving drops one that is still running.
        let started = Instant::now();
        let result = tokio::select! {
            result = timeout(GIVE_UP, capturer.capture()) => result,
            gone = operators.wait_for(|n| *n == 0) => return gone.is_ok(),
        };
        // A frame taken while the screen changed may show either side of it.
        // The next tick sees the new screen_rev and takes it again.
        if stage.screen() != (false, now) {
            continue;
        }
        let result = match result {
            Ok(result) => result,
            Err(_) => Err(CaptureError::Window("it took too long".into())),
        };
        match result {
            Ok(Capture::Frame(jpeg)) => {
                let print = Sent::Frame(fingerprint(&jpeg));
                log::debug!("picture: {} bytes, {} ms in all", jpeg.len(), started.elapsed().as_millis());
                if sent != print {
                    sent = print;
                    // Tagged with the screen it was taken at, checked just above.
                    stage.publish(Some(PictureUpdate::Frame(jpeg, now)));
                }
            }
            Ok(Capture::Closed) => {
                if sent != Sent::Closed {
                    sent = Sent::Closed;
                    stage.publish(Some(PictureUpdate::Closed));
                }
            }
            Err(e) => {
                // Said once, not every second.
                if sent != Sent::Failed {
                    log::warn!("The picture for phones failed: {e}");
                    sent = Sent::Failed;
                    stage.publish(Some(PictureUpdate::Failed));
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
#[path = "picture/linux.rs"]
mod platform;

#[cfg(windows)]
#[path = "picture/windows.rs"]
mod platform;

// macOS: not built yet. The phone says the picture didn't load.
#[cfg(not(any(target_os = "linux", windows)))]
#[path = "picture/other.rs"]
mod platform;

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use super::*;

    /// Hands out scripted results and notes how many captures ran at once.
    struct Fake {
        script: Mutex<VecDeque<Result<Capture, String>>>,
        takes: AtomicUsize,
        running: AtomicUsize,
        most_running: AtomicUsize,
        /// How long each capture takes.
        slow: Duration,
    }

    impl Fake {
        fn new(script: Vec<Result<Capture, String>>) -> Arc<Self> {
            Self::slow(script, Duration::ZERO)
        }

        fn slow(script: Vec<Result<Capture, String>>, slow: Duration) -> Arc<Self> {
            Arc::new(Self {
                script: Mutex::new(script.into()),
                takes: AtomicUsize::new(0),
                running: AtomicUsize::new(0),
                most_running: AtomicUsize::new(0),
                slow,
            })
        }

        fn takes(&self) -> usize {
            self.takes.load(Ordering::SeqCst)
        }
    }

    struct Out<'a>(&'a AtomicUsize);

    impl Drop for Out<'_> {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl Capturer for Fake {
        fn capture(&self) -> CaptureFuture<'_> {
            Box::pin(async move {
                self.takes.fetch_add(1, Ordering::SeqCst);
                let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
                self.most_running.fetch_max(now, Ordering::SeqCst);
                // Counted out again even when the loop drops this capture.
                let _out = Out(&self.running);
                tokio::time::sleep(self.slow).await;
                // The last result repeats, like a verse that stays on screen.
                let mut script = self.script.lock().unwrap();
                let next = if script.len() > 1 { script.pop_front().unwrap() } else { script[0].clone() };
                next.map_err(CaptureError::Window)
            })
        }
    }

    #[derive(Default)]
    struct Recorder {
        seen: Mutex<Vec<Option<PictureUpdate>>>,
        screen: Mutex<(bool, u64)>,
    }

    impl Recorder {
        fn seen(&self) -> Vec<Option<PictureUpdate>> {
            self.seen.lock().unwrap().clone()
        }

        fn set_screen(&self, blanked: bool, rev: u64) {
            *self.screen.lock().unwrap() = (blanked, rev);
        }
    }

    impl Stage for Recorder {
        fn publish(&self, update: Option<PictureUpdate>) {
            self.seen.lock().unwrap().push(update);
        }

        fn stopped(&self) -> bool {
            false
        }

        fn screen(&self) -> (bool, u64) {
            *self.screen.lock().unwrap()
        }
    }

    #[allow(clippy::unnecessary_wraps, reason = "it stands in for a capture, which can fail")]
    fn frame(byte: u8) -> Result<Capture, String> {
        Ok(Capture::Frame(vec![byte; 4]))
    }

    #[allow(clippy::unnecessary_wraps, reason = "compared with what `next` gives, which may be none")]
    fn frame_update(byte: u8) -> Option<PictureUpdate> {
        frame_at(byte, 0)
    }

    #[allow(clippy::unnecessary_wraps, reason = "compared with what `next` gives, which may be none")]
    fn frame_at(byte: u8, rev: u64) -> Option<PictureUpdate> {
        Some(PictureUpdate::Frame(vec![byte; 4], rev))
    }

    /// Let the spawned loop run until it waits again.
    async fn settle() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    }

    /// Advance the paused clock one tick at a time, letting the loop work.
    async fn seconds(n: u64) {
        for _ in 0..n {
            tokio::time::advance(EVERY).await;
            settle().await;
        }
    }

    fn start(
        fake: &Arc<Fake>,
    ) -> (watch::Sender<u32>, Arc<Recorder>, tokio::task::JoinHandle<()>) {
        let (tx, rx) = watch::channel(0u32);
        let stage = Arc::new(Recorder::default());
        let task = tokio::spawn(run(rx, stage.clone(), fake.clone(), EVERY));
        (tx, stage, task)
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_captured_while_no_operator_is_connected() {
        let fake = Fake::new(vec![frame(1)]);
        let (_tx, stage, _task) = start(&fake);
        seconds(30).await;
        assert_eq!(fake.takes(), 0);
        assert_eq!(stage.seen().len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_picture_comes_at_once_and_then_about_once_a_second() {
        let fake = Fake::new(vec![frame(1), frame(2), frame(3)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(fake.takes(), 1, "no wait for the first tick");
        seconds(2).await;
        assert_eq!(fake.takes(), 3);
        assert_eq!(stage.seen(), vec![frame_update(1), frame_update(2), frame_update(3)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_that_matches_the_last_is_not_sent_again() {
        let fake = Fake::new(vec![frame(7)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(10).await;
        assert!(fake.takes() >= 10, "it keeps looking");
        assert_eq!(stage.seen(), vec![frame_update(7)], "a still verse is one send");
    }

    #[tokio::test(start_paused = true)]
    async fn a_picture_that_changes_back_is_sent_again() {
        let fake = Fake::new(vec![frame(1), frame(2), frame(1)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(4).await;
        assert_eq!(stage.seen(), vec![frame_update(1), frame_update(2), frame_update(1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_operator_leaving_stops_the_captures_and_drops_the_picture() {
        let fake = Fake::new(vec![frame(1), frame(2)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(2).unwrap();
        settle().await;
        seconds(1).await;
        tx.send(1).unwrap();
        seconds(2).await;
        let busy = fake.takes();
        tx.send(0).unwrap();
        settle().await;
        assert_eq!(stage.seen().last(), Some(&None), "the picture is dropped");
        seconds(30).await;
        assert_eq!(fake.takes(), busy, "nothing is taken once nobody watches");
    }

    #[tokio::test(start_paused = true)]
    async fn it_stops_within_a_second_even_in_the_middle_of_a_capture() {
        let fake = Fake::slow(vec![frame(1)], Duration::from_secs(3));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(fake.running.load(Ordering::SeqCst), 1, "a capture is under way");
        tx.send(0).unwrap();
        settle().await;
        assert_eq!(fake.running.load(Ordering::SeqCst), 0, "dropped, not waited for");
        assert_eq!(stage.seen(), vec![None], "and no half-finished picture is sent");
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_operator_gets_a_fresh_picture_after_everyone_left() {
        let fake = Fake::new(vec![frame(5)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        tx.send(0).unwrap();
        settle().await;
        tx.send(1).unwrap();
        settle().await;
        assert_eq!(stage.seen(), vec![frame_update(5), None, frame_update(5)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_slow_capture_never_overlaps_the_next_and_ticks_do_not_pile_up() {
        let fake = Fake::slow(vec![frame(1), frame(2), frame(3), frame(4)], Duration::from_millis(2500));
        let (tx, _stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(10).await;
        assert_eq!(fake.most_running.load(Ordering::SeqCst), 1);
        // 10 s at 2.5 s a capture, plus the one in flight. Not one a second.
        assert!(fake.takes() <= 5, "ticks were skipped, not queued: {}", fake.takes());
        assert!(fake.takes() >= 3);
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_taken_while_blanked_and_the_first_frame_after_is_sent_even_if_the_same() {
        let fake = Fake::new(vec![frame(7)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        stage.set_screen(true, 1);
        seconds(1).await;
        let before = fake.takes();
        seconds(5).await;
        assert_eq!(fake.takes(), before, "nothing is taken behind Blank");
        stage.set_screen(false, 2);
        seconds(1).await;
        assert_eq!(fake.takes(), before, "the change gets time to draw first");
        tokio::time::advance(SETTLE).await;
        settle().await;
        assert_eq!(stage.seen(), vec![frame_update(7), frame_at(7, 2)], "sent again after Blank, as the new screen");
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_slide_that_looks_like_the_last_is_still_sent_as_the_new_screen() {
        let fake = Fake::new(vec![frame(7)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        stage.set_screen(false, 1);
        seconds(3).await;
        // Phones drop a picture of a screen that has gone.
        assert_eq!(stage.seen(), vec![frame_update(7), frame_at(7, 1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_frame_taken_while_the_screen_changed_is_thrown_away() {
        let fake = Fake::slow(vec![frame(1), frame(2)], Duration::from_millis(500));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        stage.set_screen(false, 1);
        tokio::time::advance(Duration::from_millis(500)).await;
        settle().await;
        assert_eq!(stage.seen(), vec![], "the frame from across the change is dropped");
        // The next tick sees the change, waits for it to draw, then takes it.
        seconds(3).await;
        assert_eq!(stage.seen(), vec![frame_at(2, 1)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_closed_window_is_said_once() {
        let fake = Fake::new(vec![Ok(Capture::Closed)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(5).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Closed)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_said_once_and_a_picture_after_it_is_sent() {
        let fake = Fake::new(vec![Err("no".into()), Err("no".into()), Err("no".into()), frame(9)]);
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(4).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Failed), frame_update(9)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_capture_that_never_comes_back_counts_as_failed() {
        let fake = Fake::slow(vec![frame(1)], Duration::from_secs(3600));
        let (tx, stage, _task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        seconds(7).await;
        assert_eq!(stage.seen(), vec![Some(PictureUpdate::Failed)]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_loop_ends_when_the_server_is_gone() {
        let fake = Fake::new(vec![frame(1)]);
        let (tx, _stage, task) = start(&fake);
        tx.send(1).unwrap();
        settle().await;
        drop(tx);
        settle().await;
        assert!(task.is_finished());
    }

    #[test]
    fn the_same_bytes_have_the_same_fingerprint_and_other_bytes_do_not() {
        assert_eq!(fingerprint(b"abc"), fingerprint(b"abc"));
        assert_ne!(fingerprint(b"abc"), fingerprint(b"abd"));
    }
}
