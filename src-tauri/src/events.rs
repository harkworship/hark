pub const EVENT_AUDIO_LEVEL: &str = "audio_level";
pub const EVENT_SONG_DETECTIONS: &str = "song_detections";
pub const EVENT_TRANSCRIPT_PARTIAL: &str = "transcript_partial";
pub const EVENT_TRANSCRIPT_FINAL: &str = "transcript_final";
pub const EVENT_AUDIO_SOURCE_LOST: &str = "audio_source_lost";
pub const EVENT_AUDIO_SOURCE_RECOVERED: &str = "audio_source_recovered";
/// How far the speech model download has got.
pub const EVENT_WHISPER_DOWNLOAD: &str = "whisper_download";
/// How far an added Bible's download has got.
pub const EVENT_BIBLE_DOWNLOAD: &str = "bible_download";

#[derive(Clone, serde::Serialize)]
pub struct AudioLevelPayload {
    pub rms: f32,
    pub peak: f32,
}

#[derive(Clone, serde::Serialize)]
pub struct TranscriptPayload {
    pub text: String,
    pub is_final: bool,
    pub confidence: f64,
}
