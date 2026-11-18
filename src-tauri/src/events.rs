pub const EVENT_AUDIO_LEVEL: &str = "audio_level";
pub const EVENT_SONG_DETECTIONS: &str = "song_detections";
pub const EVENT_TRANSCRIPT_PARTIAL: &str = "transcript_partial";
pub const EVENT_TRANSCRIPT_FINAL: &str = "transcript_final";
pub const EVENT_AUDIO_SOURCE_LOST: &str = "audio_source_lost";
pub const EVENT_AUDIO_SOURCE_RECOVERED: &str = "audio_source_recovered";

#[derive(Clone, serde::Serialize)]
pub struct AudioLevelPayload {
    pub rms: f32,
    pub peak: f32,
}

#[derive(Clone, serde::Serialize)]
pub struct TranscriptPayload {
    /// The frontend's id for the session the words were heard in. Words can
    /// still be on their way after that session stops, so the frontend checks
    /// it before it keeps them.
    pub session: u64,
    pub text: String,
    pub is_final: bool,
    pub confidence: f64,
}
