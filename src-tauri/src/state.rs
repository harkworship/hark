use std::sync::atomic::AtomicBool;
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

pub struct AppState {
    /// Shared so a long query can hold the database without holding this lock.
    pub bible_db: Option<Arc<BibleDb>>,
    pub active_translation_id: i64,
    /// How many Bible switches have been numbered. Each switch takes the next
    /// number when it arrives, so a higher number is a newer switch.
    pub translation_switches: u64,
    /// The number of the switch that set `active_translation_id`. An older
    /// switch that finishes later leaves it alone.
    pub translation_seq: u64,
    /// Hymnal slug that spoken hymn numbers like "hymn 250" resolve against.
    /// Titles search every hymnal, but a number needs one fixed target.
    pub number_hymnal: String,
    pub audio_active: Arc<AtomicBool>,
    pub stt_active: Arc<AtomicBool>,
    #[expect(dead_code, reason = "reserved for future Deepgram key injection")]
    pub deepgram_api_key: Option<String>,
    /// AI inference device preference. "auto" tries the GPU and falls back to
    /// the CPU, and "cpu" uses only the CPU. It mirrors the frontend setting.
    /// The embedder also reads the persisted store at boot, before hydration.
    pub ai_acceleration: String,
    /// Active embedder device, set once at boot. Either "CPU" or "GPU (DirectML)".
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
            translation_switches: 0,
            translation_seq: 0,
            number_hymnal: "sda".to_string(),
            audio_active: Arc::new(AtomicBool::new(false)),
            stt_active: Arc::new(AtomicBool::new(false)),
            deepgram_api_key: None,
            ai_acceleration: "auto".to_string(),
            embedder_device: "CPU".to_string(),
            whisper_device: "CPU".to_string(),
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
