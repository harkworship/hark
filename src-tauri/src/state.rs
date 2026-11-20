use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hark_bible::BibleDb;

/// Lock a mutex, recovering the guard if the mutex was poisoned.
///
/// Detection state sits behind shared mutexes on the live transcription hot
/// path. If a worker thread panics while holding one, the poison flag must not
/// turn detection off for the rest of the session. The guarded state is still
/// valid, so take the guard and carry on.
pub fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The Bible database, taken out so the caller reads it after the lock is
/// released. A slow query then holds only the database, not `AppState`.
pub fn bible_db(state: &Mutex<AppState>) -> Result<Arc<BibleDb>, String> {
    lock_or_recover(state)
        .bible_db
        .clone()
        .ok_or_else(|| "Bible database not loaded".to_string())
}

/// How many Bible switches have been numbered. It sits outside `AppState`,
/// so a switch is numbered the moment it is asked for, even while something
/// else holds that lock.
static SWITCHES: AtomicU64 = AtomicU64::new(0);

/// Number a Bible switch as it is asked for. A higher number is a newer switch.
pub fn number_switch() -> u64 {
    SWITCHES.fetch_add(1, Ordering::SeqCst) + 1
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
    pub active_translation_id: i64,
    /// The number of the switch that set `active_translation_id`, from
    /// `number_switch`. An older switch that finishes later leaves it alone.
    pub translation_revision: u64,
    /// Hymnal slug that spoken hymn numbers like "hymn 250" resolve against.
    /// Titles search every hymnal, but a number needs one fixed target.
    pub number_hymnal: String,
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
    /// Active embedder device, set once at boot. Either "CPU" or "GPU (`DirectML`)".
    pub embedder_device: String,
    /// Active Whisper device, set for each transcription session. One of
    /// "CPU", "GPU (Vulkan)" or "n/a (cloud)".
    pub whisper_device: String,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            bible_db: None,
            active_translation_id: 1, // Default to first translation (KJV)
            translation_revision: 0,
            number_hymnal: "sda".to_string(),
            audio_active: Arc::new(AtomicBool::new(false)),
            stt_active: Arc::new(AtomicBool::new(false)),
            stt_session: 0,
            stt_stopped_through: 0,
            mic_gain: hark_audio::Gain::default(),
            deepgram_api_key: None,
            ai_acceleration: "auto".to_string(),
            embedder_device: "CPU".to_string(),
            whisper_device: "CPU".to_string(),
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
mod tests {
    use super::{lock_or_recover, AppState};
    use std::sync::Mutex;

    #[test]
    fn app_state_number_hymnal_default_is_sda() {
        assert_eq!(AppState::new().number_hymnal, "sda");
    }

    #[test]
    fn app_state_ai_acceleration_defaults_to_auto() {
        let s = AppState::new();
        assert_eq!(s.ai_acceleration, "auto");
        assert_eq!(s.embedder_device, "CPU");
        assert_eq!(s.whisper_device, "CPU");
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
