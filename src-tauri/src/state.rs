use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hark_bible::BibleDb;

use crate::library::LibraryFault;

/// Lock a mutex, recovering the guard if the mutex was poisoned.
///
/// Detection state sits behind shared mutexes on the live transcription hot
/// path. If a worker thread panics while holding one, the poison flag must not
/// turn detection off for the rest of the session. The guarded state is still
/// valid, so take the guard and carry on.
pub fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Run a database query on a blocking thread. A search can wait for a
/// connection while an import holds the long lane, and that wait on an async
/// worker would stall everything else async: an i3 has only four of them.
pub async fn off_workers<T: Send + 'static, E: std::fmt::Display + Send + 'static>(
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| {
            log::error!("[DB] A query stopped unexpectedly ({e})");
            "Hark couldn't finish that lookup. Try again.".to_string()
        })?
        .map_err(|e| e.to_string())
}

/// Run slow file work on a blocking thread. A command that isn't `async` runs
/// on the app's main thread, where a slow stick or a network folder that has
/// gone away freezes every window. `stopped` is what the operator reads if the
/// work panics.
pub async fn off_main<T: Send + 'static>(
    stopped: &'static str,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| {
        log::error!("[FILES] {stopped} ({e})");
        stopped.to_string()
    })?
}

/// What any lookup says when the library did not open.
pub const NO_LIBRARY: &str =
    "Hark's library of Bibles and hymns didn't open. Restart Hark. If this comes back, install Hark again.";

/// The Bible database, taken out so the caller reads it after the lock is
/// released. A slow query then holds only the database, not `AppState`.
pub fn bible_db(state: &Mutex<AppState>) -> Result<Arc<BibleDb>, String> {
    lock_or_recover(state)
        .bible_db
        .clone()
        .ok_or_else(|| NO_LIBRARY.to_string())
}

/// The Bible database, if what goes into it will still be there after a
/// restart. Otherwise an add or an import would say done and be gone next
/// time Hark opens.
pub fn lasting_db(state: &Mutex<AppState>) -> Result<Arc<BibleDb>, String> {
    let db = bible_db(state)?;
    if !db.keeps_additions() {
        return Err("Hark couldn't open its library file, so anything added now would be gone after a restart. Restart Hark, then try again.".into());
    }
    Ok(db)
}

/// How many Bible switches have been numbered. It sits outside `AppState`,
/// so a switch is numbered the moment it is asked for, even while something
/// else holds that lock.
static SWITCHES: AtomicU64 = AtomicU64::new(0);

/// Number a Bible switch as it is asked for. A higher number is a newer switch.
pub fn number_switch() -> u64 {
    SWITCHES.fetch_add(1, Ordering::SeqCst) + 1
}

/// Held while a Bible switch checks its ID and goes in, and while an added
/// Bible is removed, so a switch can't put in force a Bible that is being
/// deleted. Take it before `AppState`, never while holding `AppState`, and
/// only off the async workers: a removal holds it for as long as the delete.
static BIBLE_CHANGE: Mutex<()> = Mutex::new(());

/// Wait for any Bible switch or removal in progress, and hold off new ones.
pub fn bible_change() -> MutexGuard<'static, ()> {
    lock_or_recover(&BIBLE_CHANGE)
}

/// The active translation and the number of the switch that set it. The
/// webview gets this with every reply or event that can change its picker, and
/// applies it only when the revision is newer than the last one it applied, so
/// a late reply never undoes a newer choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub struct ActiveTranslation {
    pub translation_id: i64,
    pub revision: u64,
}

pub struct AppState {
    /// Shared so a long query can hold the database without holding this lock.
    pub bible_db: Option<Arc<BibleDb>>,
    /// What went wrong when the library opened, if anything did.
    pub library_fault: Option<LibraryFault>,
    pub active_translation_id: i64,
    /// The number of the switch that set `active_translation_id`, from
    /// `number_switch`. An older switch that finishes later leaves it alone.
    pub translation_revision: u64,
    /// Hymnal slug that spoken hymn numbers like "hymn 250" resolve against.
    /// Titles search every hymnal, but a number needs one fixed target.
    pub number_hymnal: String,
    /// Slugs of the hymnals the operator turned off. Kept here so a database that opens
    /// after the frontend sent them still gets them.
    pub hymnals_off: Vec<String>,
    pub audio_active: Arc<AtomicBool>,
    pub stt_active: Arc<AtomicBool>,
    /// The frontend's id for the transcription session that holds `stt_active`.
    /// A stop for an older session is late, and leaves this one running.
    pub stt_session: u64,
    /// The highest session the frontend has stopped. A start for it or an
    /// earlier one is refused, so a start that arrives after its stop does
    /// not open the mic.
    pub stt_stopped_through: u64,
    /// Mic boost. Capture reads it on every callback, so `set_mic_gain` applies
    /// to a running transcription or mic check without restarting it.
    pub mic_gain: hark_audio::Gain,
    #[expect(dead_code, reason = "reserved for future Deepgram key injection")]
    pub deepgram_api_key: Option<String>,
    /// AI inference device preference. "auto" tries the GPU and falls back to
    /// the CPU, and "cpu" uses only the CPU. It mirrors the frontend setting.
    /// The embedder also reads the persisted store at boot, before hydration.
    pub ai_acceleration: String,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            bible_db: None,
            library_fault: None,
            active_translation_id: 1, // Default to first translation (KJV)
            translation_revision: 0,
            number_hymnal: "sda".to_string(),
            hymnals_off: Vec::new(),
            audio_active: Arc::new(AtomicBool::new(false)),
            stt_active: Arc::new(AtomicBool::new(false)),
            stt_session: 0,
            stt_stopped_through: 0,
            mic_gain: hark_audio::Gain::default(),
            deepgram_api_key: None,
            ai_acceleration: "auto".to_string(),
        }
    }
}

impl AppState {
    /// Put switch `revision` in force, unless a newer one already is. Returns
    /// what is in force afterwards, which is the newer switch if this one was
    /// overtaken.
    pub fn apply_switch(&mut self, revision: u64, translation_id: i64) -> ActiveTranslation {
        if revision > self.translation_revision {
            self.active_translation_id = translation_id;
            self.translation_revision = revision;
        }
        self.active_translation()
    }

    pub fn active_translation(&self) -> ActiveTranslation {
        ActiveTranslation {
            translation_id: self.active_translation_id,
            revision: self.translation_revision,
        }
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use super::AppState;
    use hark_bible::BibleDb;
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant};

    /// Start `work` on its own thread while every library connection is out, and come back
    /// once it waits for one with `AppState` free. Panics if it holds `AppState` meanwhile,
    /// which would stall the whole app for as long as the library is busy.
    pub(crate) fn stuck_on_the_library<T: Send + 'static>(
        state: &Arc<Mutex<AppState>>,
        db: &Arc<BibleDb>,
        work: impl FnOnce(&Mutex<AppState>) -> T + Send + 'static,
    ) -> mpsc::Receiver<T> {
        let handles = Arc::strong_count(db);
        let (tx, rx) = mpsc::channel();
        let state_for_work = Arc::clone(state);
        std::thread::spawn(move || {
            let _ = tx.send(work(&state_for_work));
        });
        // Taking a handle on the library is the last thing it does with `AppState`.
        until("the work never reached the library", || Arc::strong_count(db) > handles);
        until("the work holds AppState while it waits for the library", || state.try_lock().is_ok());
        rx
    }

    fn until(otherwise: &str, met: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !met() {
            assert!(Instant::now() < deadline, "{otherwise}");
            std::thread::yield_now();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{lock_or_recover, AppState};
    use std::sync::Mutex;

    #[test]
    fn a_query_waiting_for_a_connection_leaves_the_async_worker_free() {
        use std::time::Duration;
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let db = std::sync::Arc::new(db);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        std::thread::scope(|s| {
            // Every connection is out, as during an import and two searches, until the
            // async worker says it ran.
            let (held_tx, held_rx) = std::sync::mpsc::channel();
            let (ran_tx, ran_rx) = std::sync::mpsc::channel();
            let holder = &db;
            let let_go = s.spawn(move || {
                let held = holder.hold_connection();
                held_tx.send(()).unwrap();
                let ran = ran_rx.recv_timeout(Duration::from_secs(20));
                drop(held);
                ran
            });
            held_rx.recv().unwrap();
            let query_db = std::sync::Arc::clone(&db);
            runtime.block_on(async {
                let search = tokio::spawn(super::off_workers(move || {
                    query_db.load_translation_verses_for_search(1)
                }));
                // The only async worker runs other work while the search waits.
                tokio::time::sleep(Duration::from_millis(20)).await;
                assert!(!search.is_finished(), "The search can't run until a connection frees");
                ran_tx.send(()).unwrap();
                assert_eq!(search.await.unwrap().unwrap().len(), 1);
            });
            let_go.join().unwrap().expect("the search held up the async worker");
        });
    }

    #[test]
    fn a_lookup_without_a_library_says_what_to_do() {
        let state = Mutex::new(AppState::new());

        let refused = super::bible_db(&state).err().unwrap();

        assert!(refused.contains("Restart Hark"), "{refused}");
        assert_eq!(super::lasting_db(&state).err().unwrap(), refused);
    }

    #[test]
    fn nothing_is_added_to_a_library_that_forgets_it() {
        // Opened by itself, so additions would live in memory only.
        let (db, _file) = hark_bible::testing::bible_with(&[(1, "KJV")]);
        let state = Mutex::new(AppState::new());
        lock_or_recover(&state).bible_db = Some(std::sync::Arc::new(db));

        assert!(super::bible_db(&state).is_ok());
        assert!(super::lasting_db(&state).err().unwrap().contains("gone after a restart"));
    }

    #[test]
    fn app_state_number_hymnal_default_is_sda() {
        assert_eq!(AppState::new().number_hymnal, "sda");
    }

    #[test]
    fn app_state_ai_acceleration_defaults_to_auto() {
        let s = AppState::new();
        assert_eq!(s.ai_acceleration, "auto");
    }

    #[test]
    fn lock_or_recover_returns_guard_after_poisoning() {
        let mutex = Mutex::new(5_i32);

        // Poison the mutex: panic on another thread while holding the guard.
        let result = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _guard = mutex.lock().unwrap();
                    panic!("poison the mutex");
                })
                .join()
        });
        assert!(result.is_err());
        assert!(mutex.is_poisoned());

        // Recovery must hand back a usable guard instead of failing forever.
        assert_eq!(*lock_or_recover(&mutex), 5);
    }
}
