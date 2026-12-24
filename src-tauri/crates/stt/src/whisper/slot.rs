//! The one place a Whisper worker may run, so two models are never loaded at once.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The one Whisper worker slot. A worker holds it until its model is dropped, so a new
/// session can wait for it and two models (turbo is about 1 GB) are never loaded at once.
#[derive(Debug, Default)]
pub struct WorkerSlot {
    pub(super) held: AtomicBool,
    pub(super) waiting: AtomicUsize,
}

/// The slot, held until dropped.
#[derive(Debug)]
pub struct SlotGuard(Arc<WorkerSlot>);

impl Drop for SlotGuard {
    fn drop(&mut self) {
        self.0.held.store(false, Ordering::SeqCst);
    }
}

/// A session waiting for the slot, for as long as this lives.
pub struct Waiting(Arc<WorkerSlot>);

impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.waiting.fetch_sub(1, Ordering::SeqCst);
    }
}

impl WorkerSlot {
    /// Takes the slot only if no worker holds it, in one step, so two starts that both
    /// saw it free cannot both load a model.
    pub fn try_take(self: &Arc<Self>) -> Option<SlotGuard> {
        let free = self.held.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst);
        free.ok().map(|_| SlotGuard(self.clone()))
    }

    /// Say a session is waiting. The worker that holds the slot then stops decoding its
    /// queue after the chunk it is on, and that chunk too if it takes long.
    pub fn wait(self: &Arc<Self>) -> Waiting {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        Waiting(self.clone())
    }
}

impl SlotGuard {
    pub(super) fn successor_waiting(&self) -> bool {
        self.0.waiting.load(Ordering::SeqCst) > 0
    }

    /// What whisper.cpp asks between the steps of a decode. It answers yes, and sets
    /// `cut_short`, once another session has waited `grace` by the clock `now`.
    pub(super) fn outwaited(
        &self,
        grace: Duration,
        cut_short: Arc<AtomicBool>,
        now: impl Fn() -> Instant + 'static,
    ) -> impl FnMut() -> bool + 'static {
        let slot = self.0.clone();
        let mut since = None;
        move || {
            if slot.waiting.load(Ordering::SeqCst) == 0 {
                since = None;
                return false;
            }
            let now = now();
            let over = now.duration_since(*since.get_or_insert(now)) >= grace;
            if over {
                cut_short.store(true, Ordering::SeqCst);
            }
            over
        }
    }
}
