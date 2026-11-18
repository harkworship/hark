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

pub struct AppState {
    pub bible_db: Option<BibleDb>,
    pub active_translation_id: i64,
    /// Hymnal slug that spoken hymn numbers like "hymn 250" resolve against.
    /// Titles search every hymnal, but a number needs one fixed target.
    pub number_hymnal: String,
    pub audio_active: Arc<AtomicBool>,
    pub stt_active: Arc<AtomicBool>,
    /// The frontend's id for the transcription session that holds `stt_active`.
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
