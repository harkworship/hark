//! One background worker that runs only the newest request.
//!
//! The finder asks for a search on each pause in typing. Running them all
//! would queue slow work behind work nobody will read. This worker runs one
//! job at a time and holds at most one more. A newer request replaces the one
//! waiting, and a job that a newer request superseded while it ran has its
//! result dropped.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use tokio::sync::oneshot;

use crate::state::lock_or_recover;

type Job = Box<dyn FnOnce(&dyn Fn() -> bool) + Send>;

#[derive(Default)]
struct Slot {
    /// The id of the newest request.
    newest: u64,
    /// The request waiting for the worker, if any.
    queued: Option<(u64, Job)>,
    /// Set when the queue is dropped, so the worker ends.
    closed: bool,
}

#[derive(Default)]
struct Shared {
    slot: Mutex<Slot>,
    ready: Condvar,
}

pub struct LatestOnly {
    shared: Arc<Shared>,
}

impl LatestOnly {
    pub fn new(name: &str) -> Self {
        let shared = Arc::new(Shared::default());
        let worker = Arc::clone(&shared);
        thread::Builder::new()
            .name(name.to_string())
            .spawn(move || run(&worker))
            .expect("spawn the search worker");
        Self { shared }
    }

    /// Queue `job`. The reply is `None` when a newer request replaced it
    /// before it ran or superseded it while it ran, or when it panicked.
    pub fn submit<R, F>(&self, job: F) -> impl std::future::Future<Output = Option<R>>
    where
        R: Send + 'static,
        F: FnOnce() -> R + Send + 'static,
    {
        let (tx, rx) = oneshot::channel();
        let wrapped: Job = Box::new(move |still_newest: &dyn Fn() -> bool| {
            // A panic drops `tx`, so the caller hears `None`.
            if let Ok(out) = catch_unwind(AssertUnwindSafe(job)) {
                if still_newest() {
                    let _ = tx.send(out);
                }
            }
        });
        {
            let mut slot = lock_or_recover(&self.shared.slot);
            slot.newest += 1;
            // Dropping the job it replaces drops its sender, which answers `None`.
            slot.queued = Some((slot.newest, wrapped));
        }
        self.shared.ready.notify_one();
        async move { rx.await.ok() }
    }
}

impl Drop for LatestOnly {
    fn drop(&mut self) {
        lock_or_recover(&self.shared.slot).closed = true;
        self.shared.ready.notify_one();
    }
}

fn run(shared: &Shared) {
    loop {
        let (id, job) = {
            let mut slot = lock_or_recover(&shared.slot);
            loop {
                if slot.closed {
                    return;
                }
                if let Some(next) = slot.queued.take() {
                    break next;
                }
                slot = shared
                    .ready
                    .wait(slot)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        };
        job(&|| lock_or_recover(&shared.slot).newest == id);
    }
}

#[cfg(test)]
mod tests {
    use super::LatestOnly;
    use std::sync::mpsc;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    fn wait<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn a_lone_request_gets_its_result() {
        let queue = LatestOnly::new("test-search");
        assert_eq!(wait(queue.submit(|| 7)), Some(7));
    }

    #[test]
    fn a_newer_request_replaces_the_waiting_one_and_drops_the_running_one() {
        let queue = LatestOnly::new("test-search");
        let ran = Arc::new(Mutex::new(Vec::new()));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();

        let log = Arc::clone(&ran);
        let first = queue.submit(move || {
            started_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            log.lock().unwrap().push("first");
            "first"
        });
        // The worker holds the first job, so the next two wait in the slot.
        started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let log = Arc::clone(&ran);
        let second = queue.submit(move || {
            log.lock().unwrap().push("second");
            "second"
        });
        let log = Arc::clone(&ran);
        let third = queue.submit(move || {
            log.lock().unwrap().push("third");
            "third"
        });
        release_tx.send(()).unwrap();

        assert_eq!(wait(first), None, "superseded while it ran");
        assert_eq!(wait(second), None, "replaced before it ran");
        assert_eq!(wait(third), Some("third"));
        assert_eq!(*ran.lock().unwrap(), vec!["first", "third"]);
    }

    #[test]
    fn a_panicking_job_answers_none_and_the_worker_goes_on() {
        let queue = LatestOnly::new("test-search");
        let boom: Option<()> = wait(queue.submit(|| panic!("search failed")));
        assert_eq!(boom, None);
        assert_eq!(wait(queue.submit(|| 1)), Some(1));
    }
}
