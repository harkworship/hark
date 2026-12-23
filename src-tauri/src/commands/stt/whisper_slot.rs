//! One Whisper worker at a time: a new session waits for the last one to let go of its model.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::session::STOPPED_WHILE_STARTING;

/// The Whisper worker slot. A stop clears `stt_active` at once, but the worker then
/// decodes what is queued, and it holds the model (about 1 GB for turbo) until it ends. A
/// new session waits for the slot, with the mic already open, so two models are never
/// loaded together and the speech said meanwhile is kept (the channel holds 10 s). The
/// old worker sees the wait, drops what it still has queued and gives the chunk it is on
/// 5 s to finish.
pub(super) static WHISPER_SLOT: std::sync::OnceLock<Arc<hark_stt::WorkerSlot>> =
    std::sync::OnceLock::new();

/// How long a start waits for the last Whisper worker to finish.
pub(super) const OLD_WORKER_WAIT: Duration = Duration::from_secs(20);

const OLD_WORKER_STILL_RUNNING: &str = "The last Whisper session was still running, so a new \
     one could not start. Press Start listening to try again.";

/// Wait for the Whisper worker slot and take it. A stop wins over the wait, even when the
/// slot is free, so a session stopped before its task ran loads nothing. A worker that
/// outlasts `limit` refuses the start with a plain message.
pub(super) async fn wait_for_old_worker(
    slot: &Arc<hark_stt::WorkerSlot>,
    active: &AtomicBool,
    limit: Duration,
) -> Result<hark_stt::SlotGuard, String> {
    // Told to the old worker for as long as this waits, and not after.
    let _waiting = slot.wait();
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        if !active.load(Ordering::SeqCst) {
            return Err(STOPPED_WHILE_STARTING.into());
        }
        if let Some(taken) = slot.try_take() {
            return Ok(taken);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(OLD_WORKER_STILL_RUNNING.into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::Instant;

    fn new_slot() -> Arc<hark_stt::WorkerSlot> {
        Arc::default()
    }

    #[tokio::test(start_paused = true)]
    async fn a_start_waits_for_the_old_whisper_worker_to_end() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let guard = slot.try_take().unwrap();
        let release = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            drop(guard);
        });
        let started = Instant::now();
        let taken = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert!(taken.is_ok());
        assert!(
            started.elapsed() >= Duration::from_millis(100),
            "it did not wait"
        );
        release.await.unwrap();
        assert!(slot.try_take().is_none(), "the start holds the slot");
        drop(taken);
        assert!(slot.try_take().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_start_refuses_in_plain_words_when_the_old_worker_never_ends() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let _stuck = slot.try_take().unwrap();
        let waited = wait_for_old_worker(&slot, &active, Duration::from_millis(120)).await;
        assert_eq!(waited.err(), Some(OLD_WORKER_STILL_RUNNING.to_string()));
        active.store(false, Ordering::SeqCst);
        let waited = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert_eq!(waited.err(), Some(STOPPED_WHILE_STARTING.to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_stopped_before_its_task_ran_takes_no_slot_and_loads_nothing() {
        let slot = new_slot();
        let active = AtomicBool::new(false);
        let waited = wait_for_old_worker(&slot, &active, Duration::from_secs(5)).await;
        assert_eq!(waited.err(), Some(STOPPED_WHILE_STARTING.to_string()));
        assert!(slot.try_take().is_some(), "the slot was taken");
    }

    #[tokio::test(start_paused = true)]
    async fn two_starts_that_both_see_a_free_slot_cannot_both_take_it() {
        let slot = new_slot();
        let active = AtomicBool::new(true);
        let first = wait_for_old_worker(&slot, &active, Duration::from_millis(150));
        let second = wait_for_old_worker(&slot, &active, Duration::from_millis(150));
        let (first, second) = tokio::join!(first, second);
        // One got the slot. The other waited out its limit and was refused.
        assert_eq!(u8::from(first.is_ok()) + u8::from(second.is_ok()), 1);
    }
}
